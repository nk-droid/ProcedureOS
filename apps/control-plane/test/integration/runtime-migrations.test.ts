import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, crossTenantHarness, repoRoot } from '@procedureos/kernel/testing';
import type {
  CrossTenantParent,
  CrossTenantTable,
  TestDatabase,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T10-016: the runtime tables (S10 design §3). Forced RLS and (tenant_id, run_id) references keep
 * tenants apart (INV-01); pos_app never deletes and never updates decisions or checkpoints (D-04);
 * pinned run columns change only with a migration application (S10-DR-003); terminal steps change
 * only their rework link, once (S10-DR-011); obligations follow design §5.3 (S10-DR-041/042).
 */
const TABLES = [
  'execution_runs',
  'execution_variables',
  'step_executions',
  'decision_evaluations',
  'execution_obligations',
  'execution_checkpoints',
  'runtime_timers',
] as const;
const HASH = `sha256:${'0'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;

/**
 * The migrations renumbered contiguously into a temporary directory: this file's number was
 * allotted ahead of migrations other tracks are still landing, and the runner rejects gaps.
 */
function contiguousMigrations(): string {
  const source = join(repoRoot(), 'apps/control-plane/migrations');
  const dir = mkdtempSync(join(tmpdir(), 'pos-runtime-migrations-'));
  const files = readdirSync(source)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  files.forEach((file, i) => {
    copyFileSync(
      join(source, file),
      join(dir, `${String(i + 1).padStart(4, '0')}${file.slice(4)}`),
    );
  });
  return dir;
}

const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** Inserts as the superuser (bypasses RLS; constraints and triggers still apply). */
async function insert(table: string, row: Readonly<Record<string, unknown>>): Promise<void> {
  const columns = Object.keys(row);
  await tdb.postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

const tenantRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.tenants',
  row: {
    id: tenant,
    cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
    environment: 'development',
    status: 'ACTIVE',
    provisioned_via: 'FIRST_INVOCATION',
    data_region: 'aws:us-west-2',
  },
});

const run = (overrides: Record<string, unknown> = {}) => ({
  id: ids.next('run'),
  procedure_id: 'prc_01JF0000000000000000000001',
  procedure_key: 'incoming-inspection',
  procedure_version_id: 'pv_01JF0000000000000000000001',
  version_label: '1.0.0',
  artifact_hash: HASH,
  initiated_by: JSON.stringify({ type: 'USER', accountId: 'account-0001' }),
  initiating_surface: 'UI_GLOBAL_PAGE',
  inputs_hash: HASH,
  data_origin: 'SYNTHETIC',
  correlation_id: ids.next('cor'),
  ...overrides,
});
const runIdOf = (tenant: TenantId) => `run_${tenant.slice(4)}`;
const runParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.execution_runs',
  row: { tenant_id: tenant, ...run({ id: runIdOf(tenant) }) },
});

const step = (runId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('stp'),
  run_id: runId,
  node_id: 'inspectBatch',
  node_type: 'human_task',
  data_origin: 'SYNTHETIC',
  ...overrides,
});
const decision = (runId: string, n: number) => ({
  id: ids.next('dec'),
  run_id: runId,
  evaluation_kind: 'CONTEXT_RULES',
  checkpoint_attempt_key: `attempt-${String(n)}`,
  execution_revision: 1,
  decision_revision: n,
  obligation_revision: n,
  procedure_version_id: 'pv_01JF0000000000000000000001',
  artifact_hash: HASH,
  rules_hash: HASH,
  rule_set_provenance: JSON.stringify({ provenance: 'source-clause:qa-7.1', ruleVersions: {} }),
  inputs: '[]',
  material_inputs_hash: HASH,
  evaluation_time: '2026-12-10T12:00:00.000Z',
  principal: JSON.stringify({ type: 'SYSTEM_JOB', policyVersionId: 'pol-1' }),
  rule_results: '[]',
  matched_rule_ids: [],
  route: 'STANDARD',
  reason_codes: [],
  permitted_dispositions: [],
  activated_obligations: '[]',
  runtime_core_version: '0.1.0',
  evaluation_hash: HASH,
  data_origin: 'SYNTHETIC',
});
const obligation = (runId: string, n: number, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('obl'),
  run_id: runId,
  obligation_key: 'supplierCertificate',
  instance_seq: n,
  lifecycle: 'EXECUTION_GATE',
  applicability: 'ACTIVATED_BY_RULE',
  activated_by_decision_id: 'dec_01JF0000000000000000000001',
  activated_at: '2026-12-10T12:00:00.000Z',
  activated_obligation_revision: 1,
  activating_facts: JSON.stringify({ inputNames: [], factIds: [], valuesHash: HASH }),
  governing_source: JSON.stringify({ ruleProvenance: 'source-clause:qa-7.1' }),
  waivable: true,
  reuse_policy: 'SAME_SUPPORTING_FACTS',
  current_decision_id: 'dec_01JF0000000000000000000001',
  status_changed_at: '2026-12-10T12:00:00.000Z',
  ...overrides,
});
const checkpoint = (runId: string) => ({
  id: ids.next('chk'),
  run_id: runId,
  kind: 'RUN_START',
  causation_id: ids.next('cor'),
  sources: '[]',
  checked_at: '2026-12-10T12:00:00.000Z',
  freshness_ok: true,
  coverage_ok: true,
  block_codes: [],
  outcome: 'NEW_DECISION',
  holds_evaluated: '[]',
  principal: JSON.stringify({ type: 'SYSTEM_JOB' }),
  consistency: JSON.stringify({ externalLock: 'NONE', adapterLimits: [] }),
  data_origin: 'SYNTHETIC',
});
const variable = (runId: string, n: number) => ({
  run_id: runId,
  key: `var${String(n)}`,
  version: 1,
  value: JSON.stringify({ t: 'string', v: 'x' }),
  value_hash: HASH,
  sensitivity: 'INTERNAL',
  source: 'INPUT',
});
const timer = (runId: string) => {
  const id = ids.next('tmr');
  return {
    id,
    run_id: runId,
    kind: 'RECONCILE',
    fire_at: '2026-12-10T12:05:00Z',
    job_key: `rt:tmr:${id}`,
  };
};

const strip = ({ tenant_id: _, ...rest }: Record<string, unknown>) => rest;
const parents = (tenant: TenantId) => [tenantRow(tenant), runParent(tenant)];
const HARNESS: readonly CrossTenantTable[] = [
  { table: 'public.execution_runs', parents: (t) => [tenantRow(t)], row: () => strip(run()) },
  {
    table: 'public.execution_variables',
    parents,
    row: (n, t) => variable(runIdOf(t), n),
  },
  {
    table: 'public.step_executions',
    parents,
    row: (n, t) => step(runIdOf(t), { token_key: `t${String(n)}` }),
  },
  { table: 'public.decision_evaluations', parents, row: (n, t) => decision(runIdOf(t), n) },
  { table: 'public.execution_obligations', parents, row: (n, t) => obligation(runIdOf(t), n) },
  { table: 'public.execution_checkpoints', parents, row: (_n, t) => checkpoint(runIdOf(t)) },
  { table: 'public.runtime_timers', parents, row: (_n, t) => timer(runIdOf(t)) },
];

/** Tenant A's parent run, inserted; returns its ID. */
async function seedRun(overrides: Record<string, unknown> = {}): Promise<string> {
  const row = { tenant_id: tenantA, ...run(overrides) };
  await insert('execution_runs', row);
  return row.id;
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = ids.next('tnt');
  tenantB = ids.next('tnt');
  for (const tenant of [tenantA, tenantB]) await insert('tenants', tenantRow(tenant).row);
});

describe('tenant isolation (INV-01)', () => {
  it('forces row level security on every runtime table and isolates tenants', async () => {
    for (const spec of HARNESS) {
      await tdb.reset();
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    }
    expect(HARNESS.map((s) => s.table.slice('public.'.length)).sort()).toEqual([...TABLES].sort());
  });

  it("returns none of tenant A's runs or steps to tenant B, even by ID", async () => {
    const runId = await seedRun();
    const s = { tenant_id: tenantA, ...step(runId) };
    await insert('step_executions', s);
    expect(
      await asTenant(tenantB, `SELECT id FROM public.execution_runs WHERE id = ${lit(runId)}`),
    ).toEqual([]);
    expect(
      await asTenant(tenantB, `SELECT id FROM public.step_executions WHERE id = ${lit(s.id)}`),
    ).toEqual([]);
    expect(
      await asTenant(tenantA, `SELECT id FROM public.step_executions WHERE id = ${lit(s.id)}`),
    ).toEqual([{ id: s.id }]);
  });

  it("refuses a child row that points at another tenant's run", async () => {
    const runId = await seedRun();
    await expect(insert('step_executions', { tenant_id: tenantB, ...step(runId) })).rejects.toThrow(
      /step_executions_run_fk/,
    );
  });
});

describe('grants (D-04)', () => {
  it('denies DELETE on every runtime table to pos_app', async () => {
    for (const table of TABLES) {
      await expect(asTenant(tenantA, `DELETE FROM public.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it('denies UPDATE on decisions and checkpoints, and lets variables flip is_current only', async () => {
    const runId = await seedRun();
    await insert('decision_evaluations', { tenant_id: tenantA, ...decision(runId, 1) });
    await insert('execution_checkpoints', { tenant_id: tenantA, ...checkpoint(runId) });
    await insert('execution_variables', { tenant_id: tenantA, ...variable(runId, 1) });
    for (const table of ['decision_evaluations', 'execution_checkpoints']) {
      await expect(
        asTenant(tenantA, `UPDATE public.${table} SET data_origin = 'LIVE'`),
      ).rejects.toThrow(/permission denied/);
    }
    await expect(
      asTenant(tenantA, `UPDATE public.execution_variables SET value = '{"t":"null"}'`),
    ).rejects.toThrow(/permission denied/);
    await asTenant(tenantA, `UPDATE public.execution_variables SET is_current = false`);
  });
});

describe('execution_runs pin guard (S10-DR-003)', () => {
  it('rejects a pinned column change without a new migration application', async () => {
    const runId = await seedRun();
    for (const set of [
      `artifact_hash = ${lit(HASH_B)}`,
      `procedure_version_id = 'pv_01JF0000000000000000000002'`,
    ]) {
      await expect(
        asTenant(tenantA, `UPDATE public.execution_runs SET ${set} WHERE id = ${lit(runId)}`),
      ).rejects.toThrow(/POS_PINNED_COLUMN/);
    }
  });

  it('allows the change together with a new migration application ID', async () => {
    const runId = await seedRun();
    await asTenant(
      tenantA,
      `UPDATE public.execution_runs SET artifact_hash = ${lit(HASH_B)},
         migration_application_id = 'mga_01JF0000000000000000000001' WHERE id = ${lit(runId)}`,
    );
    await expect(
      asTenant(
        tenantA,
        `UPDATE public.execution_runs SET artifact_hash = ${lit(HASH)} WHERE id = ${lit(runId)}`,
      ),
    ).rejects.toThrow(/POS_PINNED_COLUMN/);
  });

  it('allows state changes and never an identity change', async () => {
    const runId = await seedRun();
    await asTenant(
      tenantA,
      `UPDATE public.execution_runs SET state = 'RUNNING', revision = revision + 1 WHERE id = ${lit(runId)}`,
    );
    await expect(
      asTenant(
        tenantA,
        `UPDATE public.execution_runs SET inputs_hash = ${lit(HASH_B)} WHERE id = ${lit(runId)}`,
      ),
    ).rejects.toThrow(/POS_IMMUTABLE_COLUMN/);
  });
});

describe('step_executions terminal guard (S10-DR-011)', () => {
  it('lets a terminal step set its rework link once and nothing else', async () => {
    const runId = await seedRun();
    const done = { tenant_id: tenantA, ...step(runId, { state: 'COMPLETED' }) };
    await insert('step_executions', done);
    const update = (set: string) =>
      asTenant(tenantA, `UPDATE public.step_executions SET ${set} WHERE id = ${lit(done.id)}`);
    await expect(update(`state = 'IN_PROGRESS'`)).rejects.toThrow(/POS_TERMINAL_STEP/);
    await expect(update(`outcome = 'FAILURE'`)).rejects.toThrow(/POS_TERMINAL_STEP/);
    await update(
      `superseded_by_step_id = 'stp_01JF0000000000000000000009', revision = revision + 1`,
    );
    await expect(
      update(`superseded_by_step_id = 'stp_01JF0000000000000000000008'`),
    ).rejects.toThrow(/POS_TERMINAL_STEP/);
  });

  it('lets an active step move and requires a skip reason for SKIPPED', async () => {
    const runId = await seedRun();
    const s = { tenant_id: tenantA, ...step(runId) };
    await insert('step_executions', s);
    await asTenant(
      tenantA,
      `UPDATE public.step_executions SET state = 'READY' WHERE id = ${lit(s.id)}`,
    );
    await expect(
      asTenant(
        tenantA,
        `UPDATE public.step_executions SET state = 'SKIPPED' WHERE id = ${lit(s.id)}`,
      ),
    ).rejects.toThrow(/step_executions_skipped_ck/);
  });
});

describe('execution_obligations guard (S10-DR-041/042)', () => {
  const update = (id: string, set: string) =>
    asTenant(tenantA, `UPDATE public.execution_obligations SET ${set} WHERE id = ${lit(id)}`);

  it('allows the design §5.3 transitions and rejects others', async () => {
    const runId = await seedRun();
    const o = { tenant_id: tenantA, ...obligation(runId, 1) };
    await insert('execution_obligations', o);
    await expect(update(o.id, `status = 'REQUIRES_REVIEW'`)).rejects.toThrow(
      /POS_OBLIGATION_TRANSITION/,
    );
    await update(o.id, `status = 'SATISFIED'`);
    await update(o.id, `status = 'REQUIRES_REVIEW'`);
    await update(o.id, `status = 'ACTIVE'`);
    await update(o.id, `status = 'WAIVED'`);
    await expect(update(o.id, `status = 'ACTIVE'`)).rejects.toThrow(/POS_OBLIGATION_TRANSITION/);
    await expect(update(o.id, `waiver_id = 'wvr_01JF0000000000000000000001'`)).rejects.toThrow(
      /POS_OBLIGATION_TRANSITION/,
    );
  });

  it('keeps the activation record and refuses waiving a non-waivable obligation', async () => {
    const runId = await seedRun();
    const o = { tenant_id: tenantA, ...obligation(runId, 1, { waivable: false }) };
    await insert('execution_obligations', o);
    await expect(
      update(o.id, `activated_by_decision_id = 'dec_01JF0000000000000000000002'`),
    ).rejects.toThrow(/POS_IMMUTABLE_COLUMN/);
    await expect(update(o.id, `status = 'WAIVED'`)).rejects.toThrow(/POS_OBLIGATION_TRANSITION/);
    await update(o.id, `activation_state = 'NOT_ACTIVATED_BY_CURRENT_DECISION'`);
  });

  it('breaches only qualification conditions', async () => {
    const runId = await seedRun();
    const gate = { tenant_id: tenantA, ...obligation(runId, 1) };
    const condition = {
      tenant_id: tenantA,
      ...obligation(runId, 2, { lifecycle: 'QUALIFICATION_CONDITION' }),
    };
    await insert('execution_obligations', gate);
    await insert('execution_obligations', condition);
    await expect(update(gate.id, `status = 'BREACHED'`)).rejects.toThrow(
      /execution_obligations_breach_ck/,
    );
    await update(condition.id, `status = 'BREACHED'`);
    await update(condition.id, `status = 'RETIRED'`);
  });
});
