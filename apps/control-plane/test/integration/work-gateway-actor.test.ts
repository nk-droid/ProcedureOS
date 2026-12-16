import type { HumanStepView, TrustedContext, Tx } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StepInputsRepository } from '../../src/modules/work/repo/step-inputs.repo.js';
import { WorkHumanTaskGateway } from '../../src/modules/work/gateway/human-task-gateway.js';
import { contextFor, TENANT_ID, testId } from '../runtime/contract/harness.js';
import { humanStep } from '../runtime/contract/human-task-gateway.contract.js';
import { createGatewayParts } from '../work/work-harness.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T11-011 (S11-AC-005, -006, -007, -011 to -014): actor checks claim a pooled step atomically,
 * refuse non-assignees and agents, and recorded inputs are validated, hashed and immutable.
 */
const U1 = 'account-u1';
const U2 = 'account-u2';
let tdb: TestDatabase;
let parts: ReturnType<typeof createGatewayParts>;
let gateway: WorkHumanTaskGateway;

const inTx = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(
    trustedContext({ tenantId: TENANT_ID, correlationId: parts.ids.next('cor') }),
    {},
    fn,
  );

const agentContext = (accountId: string): TrustedContext => ({
  ...contextFor(accountId),
  principal: { type: 'AGENT_ON_BEHALF_OF_USER', accountId, agent: 'MCP', toolKey: 'completeStep' },
});

const step = (overrides: Partial<HumanStepView> = {}): HumanStepView => humanStep(overrides);

const rows = <T extends Record<string, unknown>>(sql: string) => tdb.postgres.sql<T>(sql);

async function activatePool() {
  parts.roles.members.set('inspectors', [U1, U2]);
  parts.ir.required.set('inspectBatch', ['result']);
  return inTx((tx) => gateway.onStepActivated(tx, step()));
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});
afterAll(async () => {
  await tdb.stop();
});
beforeEach(async () => {
  await tdb.reset();
  await tdb.postgres.sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
     VALUES ($1, 'cloud-0001', 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
    [TENANT_ID],
  );
  parts = createGatewayParts();
  gateway = new WorkHumanTaskGateway(parts.deps, parts.repos);
});

describe('claiming (S11-AC-005)', () => {
  it('claims a pool assignment for the first eligible starter and refuses the second', async () => {
    const { assignmentIds } = await activatePool();
    const first = await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    expect(first).toMatchObject({ allowed: true, claimed: true, assignmentId: assignmentIds[0] });
    const second = await inTx((tx) => gateway.checkActor(tx, contextFor(U2), step(), 'START'));
    expect(second).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
    expect(await rows(`SELECT status, claimed_by_account_id FROM public.assignments`)).toEqual([
      { status: 'CLAIMED', claimed_by_account_id: U1 },
    ]);
    const events = await rows<{
      envelope: { data: { source: string; assigneeAccountId: string } };
    }>(`SELECT envelope FROM kernel.outbox_events ORDER BY id`);
    expect(events.map((e) => e.envelope.data.source)).toEqual(['POLICY', 'CLAIM']);
    expect(events[1]?.envelope.data.assigneeAccountId).toBe(U1);
  });

  it('claims for a completer too, and lets the claimant continue', async () => {
    await activatePool();
    const done = await inTx((tx) => gateway.checkActor(tx, contextFor(U2), step(), 'COMPLETE'));
    expect(done).toMatchObject({ allowed: true, claimed: true });
    const again = await inTx((tx) => gateway.checkActor(tx, contextFor(U2), step(), 'COMPLETE'));
    expect(again).toMatchObject({ allowed: true, claimed: false });
  });

  it('claims an assigned step when its assignee starts it', async () => {
    parts.roles.members.set('inspectors', [U1]);
    await inTx((tx) => gateway.onStepActivated(tx, step()));
    const started = await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    expect(started).toMatchObject({ allowed: true, claimed: true });
    expect(await rows(`SELECT status FROM public.assignments`)).toEqual([{ status: 'CLAIMED' }]);
  });

  it('leaves the pool untouched when the step-level check denies', async () => {
    await activatePool();
    parts.iam.decision = { allowed: false, code: 'SOD_VIOLATION' };
    const result = await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    expect(result).toMatchObject({
      allowed: false,
      code: 'SOD_VIOLATION',
      policyVersionId: 'policy-v1',
    });
    expect(await rows(`SELECT status FROM public.assignments`)).toEqual([{ status: 'POOL_OPEN' }]);
  });

  it('asks IAM for execution.read on the step with the actor as assignee', async () => {
    await activatePool();
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    expect(parts.iam.calls).toHaveLength(1);
    expect(parts.iam.calls[0]).toMatchObject({
      action: 'execution.read',
      resource: { kind: 'STEP' },
      facts: { kind: 'STEP', assigneeAccountIds: [U1], nodeId: 'inspectBatch' },
    });
  });

  it('answers a step with no open assignment as not actionable', async () => {
    const result = await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    expect(result).toMatchObject({ allowed: false, code: 'STEP_NOT_ACTIONABLE' });
  });

  it('does not let an approval slot be claimed as a performer task', async () => {
    parts.ir.nodes.set('approveBatch', {
      id: 'approveBatch',
      type: 'approval',
      config: { approverRole: 'inspector' },
    });
    parts.roles.members.set('inspectors', [U1, U2]);
    const approval = step({
      stepId: testId('stp', 2),
      nodeId: 'approveBatch',
      nodeType: 'approval',
    });
    await inTx((tx) => gateway.onStepActivated(tx, approval));
    const result = await inTx((tx) => gateway.checkActor(tx, contextFor(U1), approval, 'START'));
    expect(result).toMatchObject({ allowed: false, code: 'STEP_NOT_ACTIONABLE' });
  });
});

describe('who may act (S11-AC-006, -007)', () => {
  it('refuses a non-assignee and records no input for them', async () => {
    await activatePool();
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    const denied = await inTx((tx) => gateway.checkActor(tx, contextFor(U2), step(), 'COMPLETE'));
    expect(denied).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
    await expect(
      inTx((tx) =>
        gateway.recordStepInputs(tx, contextFor(U2), step(), { values: { result: 'PASS' } }),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await rows(`SELECT id FROM public.step_inputs`)).toEqual([]);
  });

  it('refuses an agent principal even for an authorized account', async () => {
    await activatePool();
    const check = await inTx((tx) => gateway.checkActor(tx, agentContext(U1), step(), 'START'));
    expect(check).toMatchObject({ allowed: false, code: 'FORBIDDEN' });
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    await expect(
      inTx((tx) =>
        gateway.recordStepInputs(tx, agentContext(U1), step(), { values: { result: 'PASS' } }),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await rows(`SELECT status FROM public.assignments`)).toEqual([{ status: 'CLAIMED' }]);
    expect(await rows(`SELECT id FROM public.step_inputs`)).toEqual([]);
  });

  it('answers two simultaneous claims with one winner (E3)', async () => {
    await activatePool();
    const results = await Promise.all([
      inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START')),
      inTx((tx) => gateway.checkActor(tx, contextFor(U2), step(), 'START')),
    ]);
    expect(results.filter((r) => r.allowed)).toHaveLength(1);
    expect(results.filter((r) => !r.allowed).map((r) => r.code)).toEqual(['FORBIDDEN']);
    expect(await rows(`SELECT status FROM public.assignments`)).toEqual([{ status: 'CLAIMED' }]);
  });
});

describe('recorded inputs (S11-AC-011, -012)', () => {
  const claimAsU1 = async () => {
    await activatePool();
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
  };

  it('records one hashed, immutable input and maps outputs to variables', async () => {
    await claimAsU1();
    const result = await inTx((tx) =>
      gateway.recordStepInputs(
        tx,
        contextFor(U1),
        step({ run: { ...step().run, currentDecisionId: testId('dec', 5) } }),
        { values: { result: 'PASS', notes: 'ok' } },
      ),
    );
    expect(result).toMatchObject({
      ok: true,
      outputs: { inspectionResult: { t: 'string', v: 'PASS' } },
    });
    const [row] = await rows<{
      payload_hash: string;
      form_definition_hash: string;
      submitted_by_account_id: string;
      decision_revision: number;
      obligation_revision: number;
      decision_id: string;
      assignment_id: string;
      authz_policy_version_id: string;
      restricted_payload: Buffer | null;
    }>(`SELECT * FROM public.step_inputs`);
    expect(row).toMatchObject({
      submitted_by_account_id: U1,
      decision_revision: 1,
      obligation_revision: 1,
      decision_id: testId('dec', 5),
      authz_policy_version_id: 'policy-v1',
      restricted_payload: null,
    });
    expect(row?.payload_hash).toBe(result.ok ? result.payloadHash : '');
    expect(row?.form_definition_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    await expect(
      tdb.postgres.sql(
        `SET app.tenant_id = '${TENANT_ID}'; UPDATE public.step_inputs SET payload_hash = payload_hash`,
        [],
        'pos_app',
      ),
    ).rejects.toThrow();
    await expect(
      tdb.postgres.sql(
        `SET app.tenant_id = '${TENANT_ID}'; DELETE FROM public.step_inputs`,
        [],
        'pos_app',
      ),
    ).rejects.toThrow();
  });

  it('is deterministic in its hash for equal values', async () => {
    await claimAsU1();
    const a = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { notes: 'n', result: 'PASS' },
      }),
    );
    await tdb.reset();
    await tdb.postgres.sql(
      `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
       VALUES ($1, 'cloud-0001', 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
      [TENANT_ID],
    );
    await claimAsU1();
    const b = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { result: 'PASS', notes: 'n' },
      }),
    );
    expect(a.ok && b.ok && a.payloadHash === b.payloadHash).toBe(true);
  });

  it('returns field errors and persists nothing for a missing required field', async () => {
    await claimAsU1();
    const result = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), { values: {} }),
    );
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'result', code: 'REQUIRED' }],
    });
    expect(await rows(`SELECT id FROM public.step_inputs`)).toEqual([]);
  });

  it('refuses a stale form hash with CONFLICT_STALE_REVISION and a refresh remediation', async () => {
    await claimAsU1();
    await expect(
      inTx((tx) =>
        gateway.recordStepInputs(tx, contextFor(U1), step(), {
          values: { result: 'PASS' },
          formDefinitionHash: `sha256:${'9'.repeat(64)}`,
        }),
      ),
    ).rejects.toMatchObject({
      code: 'CONFLICT_STALE_REVISION',
      remediation: { kind: 'REFRESH' },
    });
  });

  it('accepts the current form hash', async () => {
    await claimAsU1();
    const [form] = await rows<{ definition_hash: string }>(
      `SELECT definition_hash FROM public.forms`,
    );
    const result = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { result: 'PASS' },
        formDefinitionHash: form?.definition_hash ?? '',
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('leaves no row when the outer transaction rolls back', async () => {
    await claimAsU1();
    await expect(
      inTx(async (tx) => {
        await gateway.recordStepInputs(tx, contextFor(U1), step(), { values: { result: 'PASS' } });
        throw new Error('outer rollback');
      }),
    ).rejects.toThrow('outer rollback');
    expect(await rows(`SELECT id FROM public.step_inputs`)).toEqual([]);
  });

  it('records a step once', async () => {
    await claimAsU1();
    await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), { values: { result: 'PASS' } }),
    );
    await expect(
      inTx((tx) =>
        gateway.recordStepInputs(tx, contextFor(U1), step(), { values: { result: 'PASS' } }),
      ),
    ).rejects.toMatchObject({ code: 'STEP_NOT_ACTIONABLE' });
  });

  it('fails closed with DEPENDENCY_UNAVAILABLE when the IR cannot be adapted', async () => {
    await claimAsU1();
    const bad = step({ node: { ...step().node, dueIn: 'soon' } });
    await expect(
      inTx((tx) =>
        gateway.recordStepInputs(tx, contextFor(U1), bad, { values: { result: 'PASS' } }),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
  });
});

describe('AI assistance (S11-AC-014)', () => {
  it('marks fields prefilled from an agent draft as AI-assisted for the human submitter', async () => {
    await activatePool();
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    const draft = testId('agd', 7);
    const result = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { result: 'PASS', notes: 'drafted' },
        prefill: { source: 'AGENT_DRAFT', agentDraftId: draft, fieldKeys: ['notes'] },
      }),
    );
    expect(result.ok).toBe(true);
    const [row] = await rows<{
      field_provenance: Record<string, { aiAssisted: boolean }>;
      agent_draft_id: string;
      submitted_by_account_id: string;
    }>(`SELECT field_provenance, agent_draft_id, submitted_by_account_id FROM public.step_inputs`);
    expect(row?.field_provenance).toEqual({
      result: { class: 'USER_PROVIDED', aiAssisted: false },
      notes: { class: 'USER_PROVIDED', aiAssisted: true },
    });
    expect(row).toMatchObject({ agent_draft_id: draft, submitted_by_account_id: U1 });
    const reader = new StepInputsRepository();
    const record = await inTx((tx) => reader.getForStep(tx, TENANT_ID, step().stepId));
    expect(record).toMatchObject({ aiAssisted: true, submittedByAccountId: U1 });
  });

  it('rejects a prefill naming a field that does not exist or a malformed draft', async () => {
    await activatePool();
    await inTx((tx) => gateway.checkActor(tx, contextFor(U1), step(), 'START'));
    const unknownField = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { result: 'PASS' },
        prefill: { source: 'AGENT_DRAFT', agentDraftId: testId('agd', 7), fieldKeys: ['ghost'] },
      }),
    );
    expect(unknownField).toMatchObject({ ok: false });
    const badDraft = await inTx((tx) =>
      gateway.recordStepInputs(tx, contextFor(U1), step(), {
        values: { result: 'PASS' },
        prefill: { source: 'AGENT_DRAFT', agentDraftId: 'agd_nope', fieldKeys: ['notes'] },
      }),
    );
    expect(badDraft).toMatchObject({ ok: false, fieldErrors: [{ path: 'prefill' }] });
    expect(await rows(`SELECT id FROM public.step_inputs`)).toEqual([]);
  });
});
