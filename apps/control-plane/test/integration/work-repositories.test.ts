import type { TenantId, Tx } from '@procedureos/contracts';
import { SystemClock, UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApprovalRecordsRepository } from '../../src/modules/work/repo/approval-records.repo.js';
import type { NewApprovalRecord } from '../../src/modules/work/repo/approval-records.repo.js';
import { AssignmentsRepository } from '../../src/modules/work/repo/assignments.repo.js';
import type { NewAssignment } from '../../src/modules/work/repo/assignments.repo.js';
import { FormsRepository } from '../../src/modules/work/repo/forms.repo.js';
import type { NewStepInput } from '../../src/modules/work/repo/step-inputs.repo.js';
import { StepInputsRepository } from '../../src/modules/work/repo/step-inputs.repo.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T11-008: the work tables (S11 design §3.1–3.4). Forms, step inputs and approval records are
 * insert-only for the app role (S11-AC-011); a reassign closes the open row and the open-slot
 * index then admits a new one; terminal assignments stay closed; one tenant never reads another's
 * rows. Cross-tenant RLS probes run in the kernel's `rls-cross-tenant` suite.
 */
const HASH = `sha256:${'0'.repeat(64)}`;
const ids = new UlidGenerator();
const clock = new SystemClock();
const forms = new FormsRepository();
const assignments = new AssignmentsRepository(clock);
const stepInputs = new StepInputsRepository();
const approvals = new ApprovalRecordsRepository();

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

const lit = (value: string) => `'${value.replaceAll("'", "''")}'`;

const inTenant = <T>(tenant: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

const definition = { schemaVersion: '1' as const, fields: [] };
const newForm = () => ({
  id: ids.next('frm'),
  formKey: 'ir:pv_01JF0000000000000000000001:inspectBatch',
  formVersion: 'abc123abc123',
  procedureVersionId: 'pv_01JF0000000000000000000001' as const,
  nodeId: 'inspectBatch',
  definition,
  definitionHash: HASH,
  dataOrigin: 'SYNTHETIC' as const,
});

const stepId = ids.next('stp');
const newAssignment = (overrides: Partial<NewAssignment> = {}): NewAssignment => ({
  id: ids.next('asg'),
  runId: ids.next('run'),
  stepId,
  nodeId: 'inspectBatch',
  attempt: 1,
  kind: 'PERFORMER',
  slotKey: 'main',
  stageIndex: 0,
  assigneeKind: 'USER',
  assigneeAccountId: 'account-performer-01',
  poolRoleKey: null,
  poolMappingKey: null,
  dueAt: null,
  source: 'POLICY',
  status: 'ASSIGNED',
  display: { stepTitleKey: 'pos.fixture.title' },
  stepRevisionSeen: 1,
  decisionRevisionAtActivation: 1,
  dataOrigin: 'SYNTHETIC',
  sandbox: false,
  ...overrides,
});

const approval = (overrides: Partial<NewApprovalRecord> = {}): NewApprovalRecord => ({
  id: ids.next('apr'),
  runId: ids.next('run'),
  stepId,
  nodeId: 'approveBatch',
  attempt: 1,
  recordKind: 'DECISION',
  decisionSeq: 0,
  slotKey: 'main',
  stageIndex: 0,
  outcome: 'APPROVE',
  evidenceRefs: [],
  actorAccountId: 'account-approver-01',
  authz: { permission: 'approval.decide' },
  sod: { rules: [] },
  approvalPolicyHash: HASH,
  decisionId: ids.next('dec'),
  decisionRevision: 1,
  obligationRevision: 1,
  executionRevision: 3,
  stepRevision: 2,
  checkpointId: ids.next('chk'),
  clearanceId: 'clr-1',
  obligationKeys: ['financeApproval'],
  holdsCheckedAt: '2026-12-16T10:00:00.000Z',
  aggregateAfter: {
    mode: 'SINGLE',
    resolved: true,
    outcome: 'APPROVE',
    slots: [],
    countedApprovalRecordIds: [],
    notCounted: [],
  },
  decidedAt: '2026-12-16T10:00:00.000Z',
  correlationId: ids.next('cor'),
  dataOrigin: 'SYNTHETIC',
  ...overrides,
});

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
  for (const tenant of [tenantA, tenantB]) {
    await tdb.postgres.sql(
      `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
       VALUES ($1, $2, 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
      [tenant, `cloud-${tenant.slice(4).toLowerCase()}`],
    );
  }
});

describe('forms', () => {
  it('materializes once per key and version', async () => {
    const form = newForm();
    const first = await inTenant(tenantA, (tx) => forms.materialize(tx, tenantA, form));
    const again = await inTenant(tenantA, (tx) =>
      forms.materialize(tx, tenantA, { ...form, id: ids.next('frm') }),
    );
    expect(again.id).toBe(first.id);
    expect(first.definitionHash).toBe(HASH);
    const latest = await inTenant(tenantA, (tx) => forms.getLatestByKey(tx, tenantA, form.formKey));
    expect(latest?.id).toBe(first.id);
  });

  it('is not readable from another tenant', async () => {
    const form = newForm();
    await inTenant(tenantA, (tx) => forms.materialize(tx, tenantA, form));
    expect(await inTenant(tenantB, (tx) => forms.getLatestByKey(tx, tenantB, form.formKey))).toBe(
      null,
    );
    expect(await inTenant(tenantB, (tx) => forms.getLatestByKey(tx, tenantA, form.formKey))).toBe(
      null,
    );
  });
});

describe('assignments', () => {
  it('allows one open row per slot and a new one after a reassign', async () => {
    const first = newAssignment();
    await inTenant(tenantA, (tx) => assignments.insert(tx, tenantA, first));
    await expect(
      inTenant(tenantA, (tx) => assignments.insert(tx, tenantA, newAssignment())),
    ).rejects.toThrow();
    const closed = await inTenant(tenantA, (tx) =>
      assignments.closeOpenForStep(tx, tenantA, stepId, 'CANCELLED', 'REASSIGNED'),
    );
    expect(closed).toBe(1);
    const second = newAssignment({ assigneeAccountId: 'account-performer-02' });
    await inTenant(tenantA, (tx) => assignments.insert(tx, tenantA, second));
    const open = await inTenant(tenantA, (tx) => assignments.openForStep(tx, tenantA, stepId));
    expect(open.map((a) => a.id)).toEqual([second.id]);
    const history = await inTenant(tenantA, (tx) => assignments.forStep(tx, tenantA, stepId));
    expect(history.map((a) => a.status)).toEqual(['CANCELLED', 'ASSIGNED']);
  });

  it('claims a pooled row once', async () => {
    const pooled = newAssignment({
      assigneeKind: 'POOL',
      assigneeAccountId: null,
      poolRoleKey: 'inspector',
      poolMappingKey: 'inspectors',
      status: 'POOL_OPEN',
    });
    await inTenant(tenantA, (tx) => assignments.insert(tx, tenantA, pooled));
    expect(
      await inTenant(tenantA, (tx) => assignments.claim(tx, tenantA, pooled.id, 'account-a')),
    ).toBe(true);
    expect(
      await inTenant(tenantA, (tx) => assignments.claim(tx, tenantA, pooled.id, 'account-b')),
    ).toBe(false);
    const [row] = await inTenant(tenantA, (tx) => assignments.openForStep(tx, tenantA, stepId));
    expect(row).toMatchObject({ status: 'CLAIMED', claimedByAccountId: 'account-a' });
  });

  it('keeps a terminal row closed and its identity fixed', async () => {
    const row = newAssignment();
    await inTenant(tenantA, (tx) => assignments.insert(tx, tenantA, row));
    await expect(
      tdb.postgres.sql(
        `SET app.tenant_id = ${lit(tenantA)}; UPDATE public.assignments SET assignee_account_id = 'x' WHERE id = '${row.id}'`,
        [],
        'pos_app',
      ),
    ).rejects.toThrow(/POS_IMMUTABLE_COLUMN/);
    await inTenant(tenantA, (tx) =>
      assignments.closeOpenForStep(tx, tenantA, stepId, 'COMPLETED', 'COMPLETED'),
    );
    await expect(
      tdb.postgres.sql(
        `SET app.tenant_id = ${lit(tenantA)}; UPDATE public.assignments SET status = 'ASSIGNED', closed_at = NULL, closed_reason = NULL WHERE id = '${row.id}'`,
        [],
        'pos_app',
      ),
    ).rejects.toThrow(/POS_TERMINAL_ASSIGNMENT/);
  });
});

describe('step inputs', () => {
  const input = (formId: string, overrides = {}) => ({
    id: ids.next('sin'),
    runId: ids.next('run'),
    stepId,
    nodeId: 'inspectBatch',
    attempt: 1,
    assignmentId: null,
    formId: formId as `frm_${string}`,
    formDefinitionHash: HASH,
    payload: { result: 'PASS' },
    restrictedPayload: Uint8Array.from([1, 2, 3]),
    payloadHash: HASH,
    outputs: {},
    fieldProvenance: { result: { class: 'USER_PROVIDED' as const, aiAssisted: true } },
    agentDraftId: null,
    attestations: [] as NewStepInput['attestations'],
    submittedByAccountId: 'account-performer-01',
    authzPolicyVersionId: 'policy-1',
    decisionId: null,
    decisionRevision: 1,
    obligationRevision: 1,
    dataOrigin: 'SYNTHETIC' as const,
    ...overrides,
  });

  it('records one input per step and never returns restricted values', async () => {
    const form = await inTenant(tenantA, (tx) => forms.materialize(tx, tenantA, newForm()));
    await inTenant(tenantA, (tx) => stepInputs.insert(tx, tenantA, input(form.id)));
    await expect(
      inTenant(tenantA, (tx) => stepInputs.insert(tx, tenantA, input(form.id))),
    ).rejects.toThrow();
    const record = await inTenant(tenantA, (tx) => stepInputs.getForStep(tx, tenantA, stepId));
    expect(record).toMatchObject({ payload: { result: 'PASS' }, aiAssisted: true });
    expect(JSON.stringify(record)).not.toContain('restricted');
  });

  it('returns attestations with the statement, version and time (S11-AC-013)', async () => {
    const form = await inTenant(tenantA, (tx) => forms.materialize(tx, tenantA, newForm()));
    const attestations = [
      {
        fieldKey: 'confirm',
        statementKey: 'pos.attest.inspected',
        statementVersion: '1',
        attestedAt: '2026-12-16T10:00:00.000Z',
      },
    ];
    await inTenant(tenantA, (tx) =>
      stepInputs.insert(tx, tenantA, input(form.id, { attestations })),
    );
    const record = await inTenant(tenantA, (tx) => stepInputs.getForStep(tx, tenantA, stepId));
    expect(record).toMatchObject({ attestations, submittedByAccountId: 'account-performer-01' });
  });

  it('rejects a form from another tenant', async () => {
    const form = await inTenant(tenantB, (tx) => forms.materialize(tx, tenantB, newForm()));
    await expect(
      inTenant(tenantA, (tx) => stepInputs.insert(tx, tenantA, input(form.id))),
    ).rejects.toThrow();
  });
});

describe('approval records', () => {
  it('stores a decision and refuses the same actor deciding the same revision twice', async () => {
    const record = approval();
    await inTenant(tenantA, (tx) => approvals.insert(tx, tenantA, record));
    await expect(
      inTenant(tenantA, (tx) => approvals.insert(tx, tenantA, approval())),
    ).rejects.toThrow();
    const stored = await inTenant(tenantA, (tx) => approvals.forStep(tx, tenantA, stepId));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      outcome: 'APPROVE',
      obligationKeys: ['financeApproval'],
      stepRevision: 2,
    });
    expect(await inTenant(tenantB, (tx) => approvals.forStep(tx, tenantB, stepId))).toEqual([]);
  });
});

describe('insert-only grants (S11-AC-011)', () => {
  it('refuses UPDATE and DELETE on forms, step inputs and approval records for pos_app', async () => {
    const form = await inTenant(tenantA, (tx) => forms.materialize(tx, tenantA, newForm()));
    await inTenant(tenantA, (tx) => approvals.insert(tx, tenantA, approval()));
    const statements = [
      `UPDATE public.forms SET form_version = 'x' WHERE id = '${form.id}'`,
      `DELETE FROM public.forms WHERE id = '${form.id}'`,
      `UPDATE public.approval_records SET outcome = 'REJECT'`,
      `DELETE FROM public.approval_records`,
      `UPDATE public.step_inputs SET payload_hash = '${HASH}'`,
      `DELETE FROM public.step_inputs`,
      `DELETE FROM public.assignments`,
    ];
    for (const statement of statements) {
      await expect(
        tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantA)}; ${statement}`, [], 'pos_app'),
      ).rejects.toThrow();
    }
  });
});
