import { RUNTIME_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  AuthorizationService,
  BlockReason,
  CapabilityMap,
  ExecutionSummary,
  ExecutionView,
  GetExecutionObligationsResult,
  PermissionKey,
  StepView,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import {
  CursorCodec,
  KernelOutboxWriter,
  QueryBus,
  QueryRegistry,
  Secret,
  UlidGenerator,
} from '@procedureos/kernel';
import {
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import type { ExecState } from '@procedureos/runtime-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runtimeQueries } from '../../src/modules/runtime/queries/index.js';
import { RuntimeQueryRepository } from '../../src/modules/runtime/repo/query-repository.js';
import { RuntimeStateRepository } from '../../src/modules/runtime/repo/state-repository.js';
import { persistExecState } from '../../src/modules/runtime/services/persist.js';
import { AT, HASH, decision, header, newState, step } from './runtime-fixtures.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T10-025 through the kernel query bus: a run the caller cannot see is `NOT_FOUND`; `getExecution`
 * carries the pinned hash, the revisions and the viewer's next actions and never a fact value;
 * hold IDs need hold read permission; `listExecutions` pages by signed keyset cursors.
 */
const ids = new UlidGenerator();
const clock = new FixedClock(AT);
const state = new RuntimeStateRepository(clock);
const outbox = new KernelOutboxWriter({ ids, events: buildEventRegistry(RUNTIME_EVENTS) });

/** Accounts and their tenant-wide permissions; `procedure.read` is the hold read permission. */
const GRANTS: Readonly<Record<string, readonly PermissionKey[]>> = {
  viewer: ['execution.read'],
  manager: ['execution.read', 'procedure.read'],
  outsider: [],
};
const accountOf = (ctx: { readonly principal: { readonly type: string } }) =>
  'accountId' in ctx.principal ? String(ctx.principal.accountId) : '';
const grantsOf = (ctx: Parameters<AuthorizationService['authorize']>[0]) =>
  GRANTS[accountOf(ctx)] ?? [];

const authz: Pick<AuthorizationService, 'authorize' | 'getMyCapabilities'> = {
  authorize: (ctx, action) => {
    const allowed = grantsOf(ctx).includes(action);
    return Promise.resolve({
      allowed,
      ...(allowed ? {} : { code: 'FORBIDDEN' as const }),
      policyVersionId: 'pol-1',
      evaluatedPrincipal: accountOf(ctx),
      reasons: [],
    });
  },
  getMyCapabilities: (ctx, resources): Promise<CapabilityMap> =>
    Promise.resolve({
      policyVersionId: 'pol-1',
      evaluatedAt: AT,
      principal: accountOf(ctx),
      tenant: Object.fromEntries(grantsOf(ctx).map((key) => [key, 'ALLOWED'])),
      resources: resources.map((ref) => ({ ref, actions: {} })),
      omittedCount: 0,
    }),
};

let tdb: TestDatabase;
let bus: QueryBus;
let tenantA: TenantId;
let tenantB: TenantId;

const ctxOf = (tenantId: TenantId, accountId: string) =>
  trustedContext({
    tenantId,
    principal: { type: 'USER', accountId },
    correlationId: ids.next('cor'),
  });

async function query<T>(
  name: string,
  params: unknown,
  options: { tenant?: TenantId; account?: string; page?: object } = {},
): Promise<T> {
  const answer = await bus.execute({
    routeName: name,
    body: {
      query: name,
      schemaVersion: '1',
      params,
      ...(options.page === undefined ? {} : { page: options.page }),
    },
    ctx: ctxOf(options.tenant ?? tenantA, options.account ?? 'viewer'),
  });
  return answer.result as T;
}

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e,
  );

async function insertTenant(tenant: TenantId) {
  await tdb.postgres.sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
     VALUES ($1, $2, 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
    [tenant, `cloud-${tenant.slice(4).toLowerCase()}`],
  );
}

async function store(tenant: TenantId, exec: ExecState): Promise<ExecState> {
  await tdb.db.withTenantTx(ctxOf(tenant, 'viewer'), {}, (tx: Tx) =>
    persistExecState(
      tx,
      { repo: state, audit: { append: () => Promise.resolve(ids.next('aud')) }, outbox },
      {
        header: header(tenant),
        before: null,
        result: { ok: true, state: exec, effects: [], events: [], audits: [] },
        occurredAt: AT,
      },
    ),
  );
  return exec;
}

const holdBlock = (): BlockReason => ({
  code: 'HOLD_ACTIVE',
  messageKey: 'pos.runtime.block.holdActive',
  nextAction: 'AWAIT_HOLD_RELEASE',
  refs: { holdIds: [ids.next('hld')], stepIds: [] },
});

let blocked: ExecState;
let retried: ExecState;

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
  tenantA = ids.next('tnt');
  tenantB = ids.next('tnt');
  await insertTenant(tenantA);
  await insertTenant(tenantB);
  bus = new QueryBus({
    registry: runtimeQueries({ state, reads: new RuntimeQueryRepository(), authz })
      .reduce((registry, definition) => registry.register(definition), new QueryRegistry())
      .seal(),
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz,
    cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(7) }]), clock),
    audit: { append: () => Promise.reject(new Error('runtime queries write no audit')) },
    clock,
  });

  const base = newState();
  const reason = holdBlock();
  blocked = await store(tenantA, {
    ...base,
    run: {
      ...base.run,
      state: 'BLOCKED',
      blockReasons: [reason],
      revisions: { execution: 1, context: 3, decision: 2, obligation: 4 },
    },
    steps: [{ ...base.steps[0]!, state: 'BLOCKED', blockReasons: [reason] }],
  });
  const row: Record<string, unknown> = {
    ...decision(blocked.run.runId, 1),
    id: blocked.run.currentDecisionId,
    tenant_id: tenantA,
    route: 'TIGHTENED',
    matched_rule_ids: ['needsCertificate'],
  };
  const placeholders = Object.keys(row).map((_, i) => '$' + String(i + 1));
  await tdb.postgres.sql(
    `INSERT INTO public.decision_evaluations (${Object.keys(row).join(', ')})
     VALUES (${placeholders.join(', ')})`,
    Object.values(row),
  );

  const first = step({ attempt: 1, state: 'FAILED' });
  const second = step({ attempt: 2, state: 'READY' });
  const plain = newState();
  retried = await store(tenantA, {
    ...plain,
    steps: [{ ...first, supersededByStepId: second.stepId }, second],
  });
});

afterAll(async () => {
  await tdb.stop();
});

describe('runtime queries (T10-025)', () => {
  it('getExecution: the pinned hash, every revision and no raw fact value', async () => {
    const view = await query<ExecutionView>('getExecution', { runId: blocked.run.runId });
    expect(view.procedure).toEqual({
      id: blocked.run.procedureId,
      key: 'incoming-inspection',
      versionId: blocked.run.procedureVersionId,
      versionLabel: '1.0.0',
      artifactHash: HASH,
    });
    expect(view.revisions).toEqual({ execution: 1, context: 3, decision: 2, obligation: 4 });
    expect(view.state).toBe('BLOCKED');
    expect(view.obligations).toMatchObject({ active: 1, satisfied: 0 });
    expect(view.activeSteps.map((s) => s.stepId)).toEqual([blocked.steps[0]?.stepId]);
    expect(view.nextActions).toEqual([]);
    expect(view.currentDecision).toEqual({
      decisionId: blocked.run.currentDecisionId,
      route: 'TIGHTENED',
      matchedRuleIds: ['needsCertificate'],
      permittedDispositions: [],
      evaluatedAt: AT,
    });
    const body = JSON.stringify(view);
    expect(body).not.toContain('lotSize');
    expect(body).not.toContain('valuesHash');
  });

  it('offers next actions by the viewer capabilities', async () => {
    const view = await query<ExecutionView>('getExecution', { runId: retried.run.runId });
    const ready = retried.steps[1]?.stepId;
    expect(view.nextActions).toEqual([{ kind: 'startStep', stepId: ready, allowed: true }]);
  });

  it('answers NOT_FOUND for another tenant run and for a caller without execution.read', async () => {
    const runId = blocked.run.runId;
    for (const options of [{ tenant: tenantB }, { account: 'outsider' }]) {
      const error = await rejection(query('getExecution', { runId }, options));
      expect(error).toMatchObject({ code: 'NOT_FOUND' });
    }
    const missingStep = await rejection(query('getStepDetail', { runId, stepId: ids.next('stp') }));
    expect(missingStep).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('hides hold IDs from viewers without hold read permission', async () => {
    const runId = blocked.run.runId;
    const stepId = blocked.steps[0]!.stepId;
    const holdIds = blocked.run.blockReasons[0]?.refs.holdIds;
    const forViewer = await query<ExecutionView>('getExecution', { runId });
    const stepForViewer = await query<StepView>('getStepDetail', { runId, stepId });
    for (const reasons of [
      forViewer.blockReasons,
      forViewer.activeSteps[0]?.blockReasons,
      stepForViewer.blockReasons,
    ]) {
      expect(reasons?.[0]?.refs).toEqual({ stepIds: [] });
    }
    const forManager = await query<ExecutionView>(
      'getExecution',
      { runId },
      { account: 'manager' },
    );
    expect(forManager.blockReasons[0]?.refs.holdIds).toEqual(holdIds);
  });

  it('getStepDetail: the attempt chain, oldest first', async () => {
    const [first, second] = retried.steps;
    const view = await query<StepView>('getStepDetail', {
      runId: retried.run.runId,
      stepId: second?.stepId,
    });
    expect(view).toMatchObject({ attempt: 2, state: 'READY', revision: 1 });
    expect(view.priorAttemptStepIds).toEqual([first?.stepId]);
  });

  it('getExecutionObligations: filters by status, without activating facts', async () => {
    const runId = blocked.run.runId;
    const all = await query<GetExecutionObligationsResult>('getExecutionObligations', { runId });
    expect(all.items.map((o) => o.key)).toEqual(['supplierCertificate']);
    expect(all.items[0]).not.toHaveProperty('activatingFacts');
    const satisfied = await query<GetExecutionObligationsResult>('getExecutionObligations', {
      runId,
      status: ['SATISFIED'],
    });
    expect(satisfied.items).toEqual([]);
  });

  it('listExecutions: keyset pages by (updatedAt, runId), tenant-scoped', async () => {
    const extra = await store(tenantA, newState());
    const runs = [blocked, retried, extra].map((s) => s.run.runId);
    await tdb.postgres.sql(`UPDATE public.execution_runs SET updated_at = $2 WHERE id = $1`, [
      runs[0],
      '2026-12-10T12:00:03.000Z',
    ]);
    await tdb.postgres.sql(
      `UPDATE public.execution_runs SET updated_at = '2026-12-10T12:00:01.000Z' WHERE id = ANY($1)`,
      [runs.slice(1)],
    );
    const first = await query<{ items: ExecutionSummary[]; nextCursor?: string }>(
      'listExecutions',
      {},
      { page: { limit: 2 } },
    );
    expect(first.items[0]).toMatchObject({ runId: runs[0], blockReasonCodes: ['HOLD_ACTIVE'] });
    expect(first.nextCursor).toBeDefined();
    const second = await query<{ items: ExecutionSummary[]; nextCursor?: string }>(
      'listExecutions',
      {},
      { page: { limit: 2, cursor: first.nextCursor } },
    );
    const seen = [...first.items, ...second.items].map((item) => item.runId);
    expect(seen.toSorted()).toEqual(runs.toSorted());
    expect(second.nextCursor).toBeUndefined();
    const tied = [runs[1], runs[2]].toSorted().reverse();
    expect(seen.slice(1)).toEqual(tied);

    const blockedOnly = await query<{ items: ExecutionSummary[] }>('listExecutions', {
      state: ['BLOCKED'],
    });
    expect(blockedOnly.items.map((item) => item.runId)).toEqual([runs[0]]);
    const otherTenant = await query<{ items: ExecutionSummary[] }>(
      'listExecutions',
      {},
      { tenant: tenantB },
    );
    expect(otherTenant.items).toEqual([]);
  });
});
