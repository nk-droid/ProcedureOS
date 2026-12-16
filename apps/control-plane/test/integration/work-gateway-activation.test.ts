import type { HumanStepView, Tx } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activateStep, closeStep } from '../../src/modules/work/gateway/activation.js';
import { humanStep } from '../runtime/contract/human-task-gateway.contract.js';
import { TENANT_ID, at, testId } from '../runtime/contract/harness.js';
import { createGatewayParts } from '../work/work-harness.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T11-010 (S11-AC-001, -002, -003): activation inside the caller's transaction assigns a role
 * pool or a named account, sets the due date, enqueues `TaskAssigned` once and returns the same
 * assignments on replay; closure completes or cancels them. Fakes stand in for the IR slice and
 * role mappings; repositories, outbox and database are real.
 */
let tdb: TestDatabase;
let parts: ReturnType<typeof createGatewayParts>;

const inTx = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(
    trustedContext({ tenantId: TENANT_ID, correlationId: parts.ids.next('cor') }),
    {},
    fn,
  );

const outboxEvents = async () =>
  tdb.postgres.sql<{ event_type: string; envelope: { data: Record<string, unknown> } }>(
    `SELECT event_type, envelope FROM kernel.outbox_events ORDER BY id`,
    [],
    'pos_kernel',
  );

const assignmentRows = () =>
  tdb.postgres.sql<{ status: string; assignee_kind: string; closed_reason: string | null }>(
    `SELECT status, assignee_kind, closed_reason FROM public.assignments ORDER BY created_at, id`,
  );

const activate = (step: HumanStepView = humanStep()) =>
  inTx((tx) => activateStep(parts.deps, parts.repos, tx, step));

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
});

describe('activation (S11-AC-001)', () => {
  it('opens one pool assignment for a role with two members, due 48h out', async () => {
    parts.roles.members.set('inspectors', ['account-u1', 'account-u2']);
    const before = Date.now();
    const result = await activate(humanStep({ node: { ...humanStep().node, dueIn: 'PT48H' } }));
    expect(result.status).toBe('POOL_OPEN');
    expect(result.assignmentIds).toHaveLength(1);
    expect(result.slotCount).toBe(1);
    const due = Date.parse(result.dueAt ?? '');
    expect(due).toBeGreaterThanOrEqual(before + 48 * 3_600_000);
    expect(due).toBeLessThanOrEqual(Date.now() + 48 * 3_600_000);
    expect(await assignmentRows()).toEqual([
      { status: 'POOL_OPEN', assignee_kind: 'POOL', closed_reason: null },
    ]);
    const events = await outboxEvents();
    expect(events.map((e) => e.event_type)).toEqual(['TaskAssigned']);
    expect(events[0]?.envelope.data).toMatchObject({
      assigneeKind: 'POOL',
      poolRoleKey: 'inspector',
      kind: 'PERFORMER',
      slotKey: 'main',
      source: 'POLICY',
    });
  });

  it('assigns a single-member role to that member', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    const result = await activate();
    expect(result.status).toBe('ASSIGNED');
    expect(await assignmentRows()).toEqual([
      { status: 'ASSIGNED', assignee_kind: 'USER', closed_reason: null },
    ]);
  });

  it('opens an approval slot and keeps the requester out of the candidates', async () => {
    parts.ir.nodes.set('approveBatch', {
      id: 'approveBatch',
      type: 'approval',
      config: { approverRole: 'financeApprover', mode: 'SINGLE' },
    });
    const step = humanStep({
      stepId: testId('stp', 2),
      nodeId: 'approveBatch',
      nodeType: 'approval',
      node: { ...humanStep().node, assignment: null },
    });
    parts.roles.members.set('finance-approvers', ['account-initiator-00', 'account-approver-01']);
    const result = await activate(step);
    expect(result.status).toBe('APPROVAL_OPEN');
    // The requester is barred, so the one remaining approver is assigned directly.
    const [row] = await tdb.postgres.sql<{ kind: string; assignee_account_id: string }>(
      `SELECT kind, assignee_account_id FROM public.assignments`,
    );
    expect(row).toEqual({ kind: 'APPROVER', assignee_account_id: 'account-approver-01' });
  });

  it('reports no eligible assignee, writing nothing, when only barred accounts remain', async () => {
    parts.ir.nodes.set('approveBatch', {
      id: 'approveBatch',
      type: 'approval',
      config: { approverRole: 'financeApprover' },
    });
    parts.roles.members.set('finance-approvers', ['account-initiator-00']);
    const step = humanStep({
      stepId: testId('stp', 2),
      nodeId: 'approveBatch',
      nodeType: 'approval',
    });
    expect(await activate(step)).toEqual({ status: 'NO_ELIGIBLE_ASSIGNEE', assignmentIds: [] });
    expect(await assignmentRows()).toEqual([]);
    expect(await outboxEvents()).toEqual([]);
  });

  it('treats an unmapped or empty role as no eligible assignee', async () => {
    expect((await activate()).status).toBe('NO_ELIGIBLE_ASSIGNEE');
    parts.roles.members.set('inspectors', []);
    expect((await activate()).status).toBe('NO_ELIGIBLE_ASSIGNEE');
  });

  it('fails closed with DEPENDENCY_UNAVAILABLE on an IR shape it does not understand', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    const step = humanStep({
      node: { ...humanStep().node, assignment: { role: 'inspector', strategy: 'ROUND_ROBIN' } },
    });
    await expect(activate(step)).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      reason: 'HUMAN_POLICY_ASSIGNMENT_STRATEGY_UNKNOWN',
    });
    expect(await assignmentRows()).toEqual([]);
  });

  it('materializes the form once per definition', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    await activate();
    await tdb.postgres.sql(
      `UPDATE public.assignments SET status = 'CANCELLED', closed_at = now(), closed_reason = 'CANCELLED'`,
    );
    await activate();
    const forms = await tdb.postgres.sql<{ form_key: string; origin: string }>(
      `SELECT form_key, origin FROM public.forms`,
    );
    expect(forms).toHaveLength(1);
    expect(forms[0]?.origin).toBe('IR_INLINE');
  });
});

describe('requester and variable policies (S11-AC-002)', () => {
  it('assigns a REQUESTER policy to the run requester', async () => {
    const step = humanStep({
      node: { ...humanStep().node, assignment: { role: 'inspector', strategy: 'REQUESTER' } },
      run: { ...humanStep().run, requesterAccountId: 'account-requester-07' },
    });
    expect((await activate(step)).status).toBe('ASSIGNED');
    const [row] = await tdb.postgres.sql<{ assignee_account_id: string }>(
      `SELECT assignee_account_id FROM public.assignments`,
    );
    expect(row?.assignee_account_id).toBe('account-requester-07');
  });

  it('reports no eligible assignee for a VARIABLE policy that is not an account', async () => {
    const step = humanStep({
      node: {
        ...humanStep().node,
        assignment: { role: 'inspector', strategy: 'FROM_INPUT', fromInput: { refs: ['owner'] } },
      },
      visibleVariables: { owner: { t: 'integer', v: 7 } },
    });
    expect((await activate(step)).status).toBe('NO_ELIGIBLE_ASSIGNEE');
  });
});

describe('replay and closure (S11-AC-003)', () => {
  it('returns the open assignments on replay without new rows or events', async () => {
    parts.roles.members.set('inspectors', ['account-u1', 'account-u2']);
    const first = await activate();
    const lookups = parts.roles.lookups.length;
    const again = await activate();
    expect(again).toEqual(first);
    expect(await assignmentRows()).toHaveLength(1);
    expect(await outboxEvents()).toHaveLength(1);
    expect(parts.roles.lookups).toHaveLength(lookups);
  });

  it('completes open assignments when the step completes', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    await activate();
    await inTx((tx) => closeStep(parts.repos, tx, humanStep(), { reason: 'COMPLETED', at: at() }));
    expect(await assignmentRows()).toEqual([
      { status: 'COMPLETED', assignee_kind: 'USER', closed_reason: 'COMPLETED' },
    ]);
  });

  it('cancels with the closure reason, and closing again changes nothing', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    await activate();
    for (let i = 0; i < 2; i += 1) {
      await inTx((tx) =>
        closeStep(parts.repos, tx, humanStep(), { reason: 'OUTCOME_RESOLVED', at: at() }),
      );
    }
    expect(await assignmentRows()).toEqual([
      { status: 'CANCELLED', assignee_kind: 'USER', closed_reason: 'RESOLVED_BY_OTHERS' },
    ]);
  });

  it('allows a new activation after the previous assignment closed (rework)', async () => {
    parts.roles.members.set('inspectors', ['account-u1']);
    await activate();
    await inTx((tx) => closeStep(parts.repos, tx, humanStep(), { reason: 'REOPENED', at: at() }));
    await activate();
    expect((await assignmentRows()).map((r) => r.status)).toEqual(['CANCELLED', 'ASSIGNED']);
  });
});
