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
const ACCOUNTS = { admin: 'acct-admin', U1: 'acct-u1', U2: 'acct-u2', U3: 'acct-u3' };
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
      expect.arrayContaining(['admin', 'U2', 'U3']),
    );
  });

  it('plans FULL_8 with the quality group as a group principal', () => {
    const full = buildPlan(files, {
      profile: 'FULL_8',
      accounts: {
        admin: 'acct-admin',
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

  it('plans the platform roles, one reviewed mapping and no package enablement', () => {
    const roles = plan.steps
      .filter((s) => s.command === 'assignRole')
      .map(
        (s) =>
          `${String(s.payload['roleKey'])}=${s.actor}:${JSON.stringify(s.payload['principal'])}`,
      );
    expect(roles).toEqual([
      'PROCEDURE_AUTHOR=acct-admin:{"type":"USER","id":"acct-u1"}',
      'PROCEDURE_OWNER=acct-admin:{"type":"USER","id":"acct-u1"}',
      'PROCEDURE_REVIEWER=acct-admin:{"type":"USER","id":"acct-u2"}',
      'PUBLISHER_CONTROL_OWNER=acct-admin:{"type":"USER","id":"acct-u3"}',
      'APPROVER=acct-admin:{"type":"USER","id":"acct-u3"}',
      'PARTICIPANT=acct-admin:{"type":"USER","id":"acct-u1"}',
      'APPROVER=acct-admin:{"type":"USER","id":"acct-u2"}',
      'AUDITOR=acct-admin:{"type":"USER","id":"acct-u2"}',
    ]);
    expect(plan.steps.filter((s) => s.guard !== null)).toEqual([]);
    expect(Object.keys(SPEC_ONLY_COMMANDS)).toEqual([]);
    expect(plan.steps.map((s) => s.command)).not.toContain('enableIndustryPackage');
  });

  it('proposes as the author and reviews as a different person (the control owner)', () => {
    const [propose] = plan.steps.filter((s) => s.command === 'proposeSubjectMapping');
    const [review] = plan.steps.filter((s) => s.command === 'reviewSubjectMapping');
    expect(plan.steps.filter((s) => s.command === 'proposeSubjectMapping')).toHaveLength(1);
    expect(propose?.payload).toMatchObject({
      canonicalKind: 'SUPPLIER_SITE',
      canonicalId: 'SUP-ACME-SITE-01',
      externalValue: 'Acme Site A',
      mappingMethod: 'REVIEWED_MAPPING',
    });
    expect(propose?.actor).toBe('acct-u1');
    expect(review?.actor).toBe('acct-u3');
    expect(review?.payload['proposalRef']).toBe(propose?.idempotencyKey);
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

    it('blocks a step whose command the target does not register', async () => {
      const invoker = fake(['createRoleMapping', 'addRoleMappingMember', 'assignRole']);
      const results = await runPlan(plan, invoker);
      expect(results.filter((r) => r.status === 'DONE')).toHaveLength(plan.steps.length - 2);
      expect(results.filter((r) => r.status === 'BLOCKED').map((r) => r.detail)).toEqual([
        'command not registered',
        'command not registered',
      ]);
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
