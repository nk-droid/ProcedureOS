import { describe, expect, it } from 'vitest';
import { repoRoot } from '../src/paths.js';
import { loadContentFiles } from '../src/validate/load.js';
import {
  SEED_COMMANDS,
  SPEC_ONLY_COMMANDS,
  buildPlan,
  runPlan,
  type CommandInvoker,
  type SeedStep,
} from '../src/procedureos/plan.js';

const files = loadContentFiles(repoRoot);
const ACCOUNTS = { U1: 'acct-u1', U2: 'acct-u2', U3: 'acct-u3' };
const plan = buildPlan(files, { profile: 'COMPACT_3', accounts: ACCOUNTS });

describe('ProcedureOS seed plan (T19-029)', () => {
  it('only contains setup commands, never publish, start or approve', () => {
    for (const step of plan.steps) expect(SEED_COMMANDS).toContain(step.command);
    expect(plan.steps.map((s) => s.command).join(' ')).not.toMatch(/publish|start|approve|decide/i);
  });

  it('creates the five role mappings the procedure binds', () => {
    expect(
      plan.steps.filter((s) => s.command === 'createRoleMapping').map((s) => s.payload['key']),
    ).toEqual([
      'procurement',
      'supplier-quality',
      'compliance',
      'finance-approvers',
      'qualification-control-owner',
    ]);
  });

  it('adds the COMPACT_3 members and leaves no persona unbound', () => {
    expect(plan.unbound).toEqual([]);
    const members = plan.steps
      .filter((s) => s.command === 'addRoleMappingMember')
      .map((s) => `${String(s.payload['mappingKey'])}=${JSON.stringify(s.payload['principal'])}`);
    expect(members).toContain('procurement={"type":"USER","id":"acct-u1"}');
    expect(members).toContain('supplier-quality={"type":"USER","id":"acct-u2"}');
    expect(members).toContain('qualification-control-owner={"type":"USER","id":"acct-u3"}');
    expect(members).toHaveLength(5);
  });

  it('reports the personas that have no account yet', () => {
    expect(buildPlan(files, { profile: 'COMPACT_3', accounts: { U1: 'acct-u1' } }).unbound).toEqual(
      ['U2', 'U3'],
    );
  });

  it('plans FULL_8 with the quality group as a group principal', () => {
    const full = buildPlan(files, {
      profile: 'FULL_8',
      accounts: {
        ...Object.fromEntries(
          [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`U${String(n)}`, `acct-u${String(n)}`]),
        ),
        'G-SUPPLIER-QUALITY': 'group-sq',
      },
    });
    expect(full.unbound).toEqual([]);
    const quality = full.steps.find((s) => s.id === 'member-supplier-quality-G-SUPPLIER-QUALITY');
    expect(quality?.payload['principal']).toEqual({ type: 'GROUP', id: 'group-sq' });
  });

  it('has valid, unique, deterministic idempotency keys', () => {
    const keys = plan.steps.map((s) => s.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
    expect(buildPlan(files, { profile: 'COMPACT_3', accounts: ACCOUNTS })).toEqual(plan);
  });

  it('guards exactly the steps whose command is not on main', () => {
    const guarded = new Set(plan.steps.filter((s) => s.guard !== null).map((s) => s.command));
    expect(guarded).toEqual(new Set(Object.keys(SPEC_ONLY_COMMANDS)));
    // One propose per mapping of the fixture, one review for the reviewed mapping.
    expect(plan.steps.filter((s) => s.command === 'reviewSubjectMapping')).toHaveLength(1);
    expect(plan.steps.filter((s) => s.command === 'enableIndustryPackage')).toHaveLength(2);
  });

  describe('runPlan', () => {
    const fake = (supported: string[], failOn?: string): CommandInvoker & { sent: SeedStep[] } => {
      const sent: SeedStep[] = [];
      return {
        sent,
        supports: (c) => supported.includes(c),
        invoke: (step) => {
          sent.push(step);
          return Promise.resolve(
            step.id === failOn ? { ok: false, detail: 'rejected' } : { ok: true },
          );
        },
      };
    };

    it('blocks guarded steps and runs the others in order', async () => {
      const invoker = fake(['createRoleMapping', 'addRoleMappingMember']);
      const results = await runPlan(plan, invoker);
      expect(
        invoker.sent
          .map((s) => s.command)
          .every((c) => c.endsWith('RoleMapping') || c === 'addRoleMappingMember'),
      ).toBe(true);
      expect(results.filter((r) => r.status === 'DONE')).toHaveLength(10);
      const blocked = results.filter((r) => r.status === 'BLOCKED');
      expect(blocked.length).toBe(plan.steps.length - 10);
      expect(blocked[0]?.detail).toBe('waiting for T19-010 (package enablement)');
    });

    it('stops at the first failed step', async () => {
      const invoker = fake([...SEED_COMMANDS], 'mapping-compliance');
      const results = await runPlan(plan, invoker);
      expect(results.at(-1)).toEqual({
        id: 'mapping-compliance',
        status: 'FAILED',
        detail: 'rejected',
      });
      expect(invoker.sent.at(-1)?.id).toBe('mapping-compliance');
    });
  });
});
