import type {
  AuthorizationService,
  HumanStepView,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { CursorCodec, DomainRejection, QueryBus, QueryRegistry, Secret } from '@procedureos/kernel';
import {
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerWorkQueries } from '../../src/modules/work/index.js';
import { TENANT_ID } from '../runtime/contract/harness.js';
import { humanStep } from '../runtime/contract/human-task-gateway.contract.js';
import { NOW, createDecideHarness, decisionPayload } from '../work/decide-harness.js';
import type { DecideHarness } from '../work/decide-harness.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * `getTaskDetail` and `getApprovalHistory` through the query bus on a real database (S11 design
 * §4.2, T11-018; S11-AC-038): the viewer's actions with reason codes, the form, the approval
 * policy and progress, comment visibility, and NOT_FOUND for a stranger and another tenant.
 * S10 is the decide harness's in-memory runtime, made tenant-aware here.
 */
const MAPPING = 'supplier-quality';
const Q = 'acct-q';
const OTHER_TENANT = 'tnt_01JF0000000000000000000002' as TenantId;
const clock = new FixedClock(NOW);

let tdb: TestDatabase;
let h: DecideHarness;
let bus: QueryBus;
const unreadable = new Set<string>();
const privileged = new Set<string>();

const readerOf = (): Pick<AuthorizationService, 'authorize' | 'getMyCapabilities'> => ({
  // `execution.read` is refused to the blocked; everything else is as S03's engine decides.
  authorize: (ctx, permission, resource, facts, scope) =>
    ctx.principal.type === 'USER' &&
    unreadable.has(ctx.principal.accountId) &&
    permission === 'execution.read'
      ? Promise.resolve({
          allowed: false,
          code: 'FORBIDDEN',
          policyVersionId: 'policy-v7',
          evaluatedPrincipal: 'user',
          reasons: ['NO_GRANT'],
        } as never)
      : h.iam.authorize(ctx, permission, resource, facts, scope),
  getMyCapabilities: (ctx) => {
    const allowed =
      ctx.principal.type === 'USER' && privileged.has(ctx.principal.accountId)
        ? 'ALLOWED'
        : 'DENIED';
    return Promise.resolve({
      tenant: { 'execution.manage': allowed, 'audit.read': allowed },
      resources: [],
    } as never);
  },
});

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});
afterAll(async () => {
  await tdb.stop();
});
beforeEach(async () => {
  await tdb.reset();
  for (const [id, cloud] of [
    [TENANT_ID, 'cloud-0001'],
    [OTHER_TENANT, 'cloud-0002'],
  ] as const) {
    await tdb.postgres.sql(
      `INSERT INTO public.tenants (id, cloud_id, environment, status, provisioned_via, data_region)
       VALUES ($1, $2, 'development', 'ACTIVE', 'FIRST_INVOCATION', 'aws:us-west-2')`,
      [id, cloud],
    );
  }
  unreadable.clear();
  privileged.clear();
  h = createDecideHarness(tdb);
  h.roles.members.set(MAPPING, [Q, 'acct-q2']);
  for (const account of [Q, 'acct-q2']) {
    h.iam.grants.add(account);
    h.iam.member(MAPPING, account);
  }
  h.ir.labels = {
    'pos.fixture.qualityReview.title': 'Quality review',
    'pos.fixture.inspectBatch.title': 'Inspect the batch',
  };
  const authz = readerOf();
  // A step belongs to its tenant: another tenant's caller does not see it.
  const runtime = {
    runCheckpoint: h.runtime.runCheckpoint.bind(h.runtime),
    assertControlledAction: h.runtime.assertControlledAction.bind(h.runtime),
    applyApprovalOutcome: h.runtime.applyApprovalOutcome.bind(h.runtime),
    getStepView: (tx: Tx, ctx: TrustedContext, stepId: HumanStepView['stepId']) =>
      h.runtime.getStepView(tx, ctx, stepId).then((step) => {
        if (step.tenantId !== ctx.tenantId) throw new DomainRejection('NOT_FOUND');
        return step;
      }),
  };
  const registry = registerWorkQueries(new QueryRegistry(), {
    clock,
    iam: authz,
    capabilities: authz,
    runtime: runtime,
    ir: h.ir,
    evidence: h.evidence,
    roles: h.roles,
  }).seal();
  bus = new QueryBus({
    registry,
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz,
    cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(7) }]), clock),
    audit: { append: () => Promise.reject(new Error('work queries write no audit')) },
    clock,
  });
});

const ctxFor = (account: string, tenantId: TenantId = TENANT_ID) =>
  trustedContext({
    tenantId,
    principal: { type: 'USER', accountId: account },
    correlationId: h.ids.next('cor'),
    receivedAt: NOW as TrustedContext['receivedAt'],
  });

async function ask(name: string, params: Record<string, unknown>, account = Q, tenant = TENANT_ID) {
  const answer = await bus.execute({
    routeName: name,
    body: { query: name, schemaVersion: '1', params },
    ctx: ctxFor(account, tenant),
  });
  return answer.result as Record<string, unknown>;
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && 'code' in error) return String((error as { code: unknown }).code);
    throw error;
  }
  return 'OK';
}

describe('getTaskDetail', () => {
  it('shows an approval step with its policy, who may decide, and the revisions to echo', async () => {
    const step = await h.openStep();
    const detail = await ask('getTaskDetail', { stepId: step.stepId });
    expect(detail).toMatchObject({
      stepId: step.stepId,
      runId: step.runId,
      nodeId: 'qualityReview',
      nodeType: 'approval',
      state: 'WAITING_APPROVAL',
      title: 'Quality review',
      stepRevision: step.stepRevision,
      actions: {
        complete: { allowed: false, reasonCode: 'NOT_A_WORK_STEP' },
        decide: { allowed: true },
      },
      approval: {
        mode: 'SINGLE',
        outcomes: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
        commentRequiredFor: ['REJECT', 'REQUEST_CHANGES'],
        roleKey: 'qualityReviewer',
        resolved: false,
      },
      expected: {
        stepRevision: step.stepRevision,
        executionRevision: step.run.executionRevision,
        decisionRevision: step.run.decisionRevision,
        obligationRevision: step.run.obligationRevision,
      },
    });
  });

  it('gives the reason when the viewer may not decide, and after a decision', async () => {
    const step = await h.openStep();
    const outsider = await ask('getTaskDetail', { stepId: step.stepId }, 'acct-not-in-role');
    expect(outsider['actions']).toMatchObject({
      decide: { allowed: false, reasonCode: 'FORBIDDEN' },
    });
    const decided = await h.decide(Q, decisionPayload(step));
    expect(decided.ok).toBe(true);
    const after = await ask('getTaskDetail', { stepId: step.stepId });
    expect(after['approval']).toMatchObject({ resolved: true, outcome: 'APPROVE' });
    expect(after['actions']).toMatchObject({ decide: { allowed: false } });
  });

  it('shows a human task with its form and who may complete it', async () => {
    h.roles.members.set('inspectors', ['acct-u1']);
    h.ir.roles = [...h.ir.roles, { key: 'inspector', mappingKey: 'role-mapping:inspectors' }];
    h.ir.required.set('inspectBatch', ['result']);
    const step = humanStep({
      tenantId: TENANT_ID,
      runId: h.ids.next('run'),
      stepId: h.ids.next('stp'),
    });
    h.runtime.steps.set(step.stepId, step);
    await tdb.db.withTenantTx(ctxFor('activation'), {}, (tx) =>
      h.gateway.onStepActivated(tx, step),
    );
    const mine = await ask('getTaskDetail', { stepId: step.stepId }, 'acct-u1');
    expect(mine).toMatchObject({
      nodeType: 'human_task',
      title: 'Inspect the batch',
      actions: { complete: { allowed: true } },
      form: { definition: { fields: expect.any(Array) as unknown[] } },
    });
    expect(mine['approval']).toBeUndefined();
    expect((mine['form'] as { formId: string }).formId).toMatch(/^frm_/);
    expect(mine['expected']).toMatchObject({
      formDefinitionHash: expect.stringMatching(/^sha256:/) as string,
    });
    const other = await ask('getTaskDetail', { stepId: step.stepId }, 'acct-u2');
    expect(other['actions']).toMatchObject({
      complete: { allowed: false, reasonCode: 'NOT_ASSIGNEE' },
    });
  });

  it('says NOT_FOUND to a stranger, for an unknown step and across tenants', async () => {
    const step = await h.openStep();
    unreadable.add('acct-stranger');
    expect(await code(ask('getTaskDetail', { stepId: step.stepId }, 'acct-stranger'))).toBe(
      'NOT_FOUND',
    );
    expect(await code(ask('getTaskDetail', { stepId: h.ids.next('stp') }))).toBe('NOT_FOUND');
    expect(await code(ask('getTaskDetail', { stepId: step.stepId }, Q, OTHER_TENANT))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('getApprovalHistory', () => {
  it("lists a step's decisions with the comment for participants, not for others", async () => {
    const step = await h.openStep();
    expect(
      (await h.decide(Q, decisionPayload(step, 'REJECT', { comment: 'The CAPA is open.' }))).ok,
    ).toBe(true);
    const mine = await ask('getApprovalHistory', { stepId: step.stepId });
    expect(mine['items']).toEqual([
      expect.objectContaining({
        slotKey: 'main',
        outcome: 'REJECT',
        actorDisplay: Q,
        countState: 'COUNTED',
        commentVisible: true,
        comment: 'The CAPA is open.',
      }),
    ]);
    const others = await ask('getApprovalHistory', { runId: step.runId }, 'acct-q2');
    const [item] = others['items'] as Record<string, unknown>[];
    expect(item).toMatchObject({ outcome: 'REJECT', commentVisible: false });
    expect(item).not.toHaveProperty('comment');
    privileged.add('acct-q2');
    const manager = await ask('getApprovalHistory', { runId: step.runId }, 'acct-q2');
    expect((manager['items'] as Record<string, unknown>[])[0]).toMatchObject({
      commentVisible: true,
    });
  });

  it('says NOT_FOUND to a stranger, for an unknown run and across tenants', async () => {
    const step = await h.openStep();
    await h.decide(Q, decisionPayload(step));
    unreadable.add('acct-stranger');
    expect(await code(ask('getApprovalHistory', { stepId: step.stepId }, 'acct-stranger'))).toBe(
      'NOT_FOUND',
    );
    expect(await code(ask('getApprovalHistory', { runId: h.ids.next('run') }))).toBe('NOT_FOUND');
    expect(await code(ask('getApprovalHistory', { runId: step.runId }, Q, OTHER_TENANT))).toBe(
      'NOT_FOUND',
    );
    expect(await code(ask('getApprovalHistory', {}))).toBe('VALIDATION_FAILED');
  });
});
