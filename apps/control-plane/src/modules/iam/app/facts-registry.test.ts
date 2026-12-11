import type { AuthzFacts, ResourceKind, ResourceRef, Tx } from '@procedureos/contracts';
import { KernelError, KernelInvariantError } from '@procedureos/kernel';
import { FixedClock, TEST_TENANT_ID, trustedContext } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { FactsLoaderRegistrationError, FactsLoaderRegistry, refKey } from './facts-registry.js';
import type { AuthzFactsLoader } from './facts-registry.js';

const TX = Object.freeze({}) as Tx;
const ctx = trustedContext();
const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const LOADED = { loadedAt: clock.now(), loadedBy: 'test' };

const procedureFacts = (id: string): AuthzFacts => ({
  kind: 'PROCEDURE',
  procedureId: id,
  ownerAccountIds: [],
  ...LOADED,
});

/** A loader over fixed facts that records its calls. */
function loader(
  module: string,
  kinds: readonly ResourceKind[],
  facts: Readonly<Record<string, AuthzFacts>> = {},
): AuthzFactsLoader & { readonly calls: (readonly ResourceRef[])[] } {
  const calls: (readonly ResourceRef[])[] = [];
  return {
    module,
    kinds,
    calls,
    load: (_tx, _ctx, refs) => {
      calls.push(refs);
      const found = refs.flatMap((ref): [string, AuthzFacts][] => {
        const f = facts[ref.id];
        return f === undefined ? [] : [[ref.id, f]];
      });
      return Promise.resolve(new Map(found));
    },
  };
}

describe('registerFactsLoader', () => {
  it('takes one loader per kind and reports the kinds without one', () => {
    const registry = new FactsLoaderRegistry({ clock })
      .registerFactsLoader(loader('procedures', ['PROCEDURE', 'PROCEDURE_VERSION']))
      .registerFactsLoader(loader('executions', ['EXECUTION']));
    const report = registry.report();
    expect(report.loaded).toEqual(['TENANT', 'PROCEDURE', 'PROCEDURE_VERSION', 'EXECUTION']);
    expect(report.missing).toContain('APPROVAL');
    expect(report.missing).not.toContain('TENANT');
    expect(report.loaded.length + report.missing.length).toBe(25);
  });

  it.each([
    ['a kind twice', ['EXECUTION'], /already loaded by executions/],
    ['built-in TENANT facts', ['TENANT'], /built in/],
    ['an unknown kind', ['WIDGET'], /unknown kind WIDGET/],
    ['no kinds', [], /must not be empty/],
  ])('refuses %s', (_label, kinds, problem) => {
    const registry = new FactsLoaderRegistry({ clock }).registerFactsLoader(
      loader('executions', ['EXECUTION']),
    );
    const register = () =>
      registry.registerFactsLoader(loader('other', kinds as readonly ResourceKind[]));
    expect(register).toThrow(FactsLoaderRegistrationError);
    expect(register).toThrow(problem);
  });

  it('refuses loaders once sealed', () => {
    const registry = new FactsLoaderRegistry({ clock }).seal();
    expect(() => registry.registerFactsLoader(loader('late', ['HOLD']))).toThrow(/sealed/);
  });
});

describe('loadMany', () => {
  it('calls each loader once per kind with the distinct refs', async () => {
    const procedures = loader('procedures', ['PROCEDURE', 'PROCEDURE_VERSION'], {
      prc_1: procedureFacts('prc_1'),
      prc_2: procedureFacts('prc_2'),
    });
    const registry = new FactsLoaderRegistry({ clock }).registerFactsLoader(procedures);
    const refs: ResourceRef[] = [
      { kind: 'PROCEDURE', id: 'prc_1' },
      { kind: 'PROCEDURE', id: 'prc_2' },
      { kind: 'PROCEDURE', id: 'prc_1' },
      { kind: 'PROCEDURE', id: 'prc_gone' },
      { kind: 'PROCEDURE_VERSION', id: 'pv_1' },
    ];
    const facts = await registry.loadMany(TX, ctx, refs);
    expect(procedures.calls).toEqual([
      [
        { kind: 'PROCEDURE', id: 'prc_1' },
        { kind: 'PROCEDURE', id: 'prc_2' },
        { kind: 'PROCEDURE', id: 'prc_gone' },
      ],
      [{ kind: 'PROCEDURE_VERSION', id: 'pv_1' }],
    ]);
    expect([...facts.keys()]).toEqual(['PROCEDURE:prc_1', 'PROCEDURE:prc_2']);
  });

  it('builds the caller’s own tenant facts and omits kinds without a loader', async () => {
    const registry = new FactsLoaderRegistry({ clock });
    const own = { kind: 'TENANT', id: TEST_TENANT_ID } as const;
    const facts = await registry.loadMany(TX, ctx, [
      own,
      { kind: 'TENANT', id: 'tnt_01JF0000000000000000000099' },
      { kind: 'APPROVAL', id: 'apr_1' },
    ]);
    expect([...facts.keys()]).toEqual([refKey(own)]);
    expect(facts.get(refKey(own))).toEqual({ kind: 'TENANT', ...LOADED, loadedBy: 'iam' });
  });

  it('accepts generic facts for kinds without their own shape', async () => {
    const generic: AuthzFacts = { kind: 'GENERIC', ownerAccountIds: ['acc-1'], ...LOADED };
    const registry = new FactsLoaderRegistry({ clock }).registerFactsLoader(
      loader('integrations', ['INTEGRATION'], { int_1: generic }),
    );
    const facts = await registry.loadMany(TX, ctx, [{ kind: 'INTEGRATION', id: 'int_1' }]);
    expect(facts.get('INTEGRATION:int_1')).toBe(generic);
  });

  it('fails closed on facts of another kind', async () => {
    const registry = new FactsLoaderRegistry({ clock }).registerFactsLoader(
      loader('executions', ['EXECUTION'], { run_1: procedureFacts('prc_1') }),
    );
    await expect(
      registry.loadMany(TX, ctx, [{ kind: 'EXECUTION', id: 'run_1' }]),
    ).rejects.toMatchObject({ invariant: 'iam.facts_kind_mismatch' });
  });

  it('answers a loader failure as DEPENDENCY_UNAVAILABLE and keeps database errors', async () => {
    const failing = (error: Error): AuthzFactsLoader => ({
      module: 'executions',
      kinds: ['EXECUTION'],
      load: () => Promise.reject(error),
    });
    const load = (error: Error) =>
      new FactsLoaderRegistry({ clock })
        .registerFactsLoader(failing(error))
        .loadMany(TX, ctx, [{ kind: 'EXECUTION', id: 'run_1' }]);

    const outage = await load(new Error('socket hang up')).catch((e: unknown) => e);
    expect(outage).toBeInstanceOf(KernelError);
    expect(outage).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });

    const rls = Object.assign(new Error('new row violates row-level security policy'), {
      code: '42501',
    });
    await expect(load(rls)).rejects.toBe(rls);
    const defect = new KernelInvariantError('x.y', 'defect');
    await expect(load(defect)).rejects.toBe(defect);
  });
});
