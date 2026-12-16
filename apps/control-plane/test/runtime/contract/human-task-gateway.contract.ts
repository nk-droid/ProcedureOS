import type { HumanStepView, HumanTaskGateway, Tx } from '@procedureos/contracts';
import {
  PROCEDURE_ID,
  RUN_ID,
  TENANT_ID,
  VERSION_ID,
  assertNoNetworkIo,
  at,
  check,
  checkEqual,
  contextFor,
  runPortContract,
  testId,
} from './harness.js';
import type { PortCaseResult, PortContractCase, PortTargetFactory } from './harness.js';

export type HumanTaskGatewayContractTarget = {
  readonly port: HumanTaskGateway;
  readonly tx: Tx;
  /** Makes exactly `accountIds` eligible to perform `step` (S11 owns how: roles, pools). */
  setEligible(step: HumanStepView, accountIds: readonly string[]): Promise<void>;
  /** Makes `fields` required on the step's form. */
  requireFields(step: HumanStepView, fields: readonly string[]): Promise<void>;
};

export const PERFORMER = 'account-performer-01';
export const OUTSIDER = 'account-outsider-02';

/** A `READY` human step of a synthetic run; override any field. */
export function humanStep(overrides: Partial<HumanStepView> = {}): HumanStepView {
  return {
    tenantId: TENANT_ID,
    runId: RUN_ID,
    stepId: testId('stp', 1),
    stepRevision: 1,
    nodeId: 'inspectBatch',
    nodeType: 'human_task',
    attempt: 1,
    iteration: 0,
    state: 'READY',
    activationKind: 'GRAPH',
    procedure: {
      procedureId: PROCEDURE_ID,
      procedureKey: 'incoming-inspection',
      versionId: VERSION_ID,
      versionLabel: '1.0.0',
      displayName: 'Incoming inspection',
    },
    run: {
      state: 'RUNNING',
      initiatedBy: { type: 'USER', accountId: 'account-initiator-00' },
      dataOrigin: 'SYNTHETIC',
      executionRevision: 3,
      decisionRevision: 1,
      obligationRevision: 1,
    },
    node: {
      title: { key: 'pos.fixture.inspectBatch.title' },
      assignment: { role: 'inspector' },
      completion: { kind: 'form' },
      outputs: [{ field: 'result', variable: 'inspectionResult' }],
      form: {
        formKey: 'inspection',
        formVersion: '1',
        definitionHash: `sha256:${'1'.repeat(64)}`,
      },
    },
    obligations: [],
    performerFacts: [],
    visibleVariables: {},
    ...overrides,
  };
}

const APPROVAL_STEP = humanStep({
  stepId: testId('stp', 2),
  nodeId: 'approveBatch',
  nodeType: 'approval',
});

const activate = async (t: HumanTaskGatewayContractTarget, step = humanStep()) => {
  await t.setEligible(step, [PERFORMER]);
  return t.port.onStepActivated(t.tx, step);
};

export const HUMAN_TASK_GATEWAY_CASES: readonly PortContractCase<HumanTaskGatewayContractTarget>[] =
  [
    {
      id: 'human-task-gateway/activation-assigns',
      async run(t) {
        const result = await activate(t);
        check(result.status === 'ASSIGNED' || result.status === 'POOL_OPEN', 'assigned or pooled');
        check(result.assignmentIds.length > 0, 'assignment IDs returned');
      },
    },
    {
      id: 'human-task-gateway/approval-opens',
      async run(t) {
        const result = await activate(t, APPROVAL_STEP);
        checkEqual(result.status, 'APPROVAL_OPEN', 'status');
      },
    },
    {
      id: 'human-task-gateway/no-eligible-assignee',
      async run(t) {
        await t.setEligible(humanStep(), []);
        const result = await t.port.onStepActivated(t.tx, humanStep());
        checkEqual(result.status, 'NO_ELIGIBLE_ASSIGNEE', 'status');
        checkEqual(result.assignmentIds, [], 'assignmentIds');
      },
    },
    {
      id: 'human-task-gateway/activation-idempotent',
      async run(t) {
        const first = await activate(t);
        const second = await t.port.onStepActivated(t.tx, humanStep());
        checkEqual(second.assignmentIds, first.assignmentIds, 'assignmentIds on re-activation');
      },
    },
    {
      id: 'human-task-gateway/assignee-allowed',
      async run(t) {
        const { assignmentIds } = await activate(t);
        for (const action of ['START', 'COMPLETE'] as const) {
          const check_ = await t.port.checkActor(t.tx, contextFor(PERFORMER), humanStep(), action);
          checkEqual(check_.allowed, true, `${action} allowed`);
          check(
            check_.assignmentId !== undefined && assignmentIds.includes(check_.assignmentId),
            'actor check names the assignment',
          );
          check(check_.policyVersionId.length > 0, 'policyVersionId recorded');
        }
      },
    },
    {
      id: 'human-task-gateway/outsider-forbidden',
      async run(t) {
        await activate(t);
        const result = await t.port.checkActor(t.tx, contextFor(OUTSIDER), humanStep(), 'COMPLETE');
        checkEqual(result.allowed, false, 'allowed');
        checkEqual(result.code, 'FORBIDDEN', 'code');
      },
    },
    {
      id: 'human-task-gateway/closed-step-not-actionable',
      async run(t) {
        await activate(t);
        await t.port.onStepClosed(t.tx, humanStep(), { reason: 'CANCELLED', at: at() });
        const result = await t.port.checkActor(
          t.tx,
          contextFor(PERFORMER),
          humanStep({ state: 'CANCELLED' }),
          'COMPLETE',
        );
        checkEqual(result.allowed, false, 'allowed');
        checkEqual(result.code, 'STEP_NOT_ACTIONABLE', 'code');
      },
    },
    {
      id: 'human-task-gateway/inputs-recorded',
      async run(t) {
        await activate(t);
        await t.requireFields(humanStep(), ['result']);
        const result = await t.port.recordStepInputs(t.tx, contextFor(PERFORMER), humanStep(), {
          values: { result: 'PASS' },
        });
        check(result.ok, 'inputs accepted');
        check(result.payloadHash.length > 0, 'payloadHash returned');
        check(result.stepInputId.length > 0, 'stepInputId returned');
      },
    },
    {
      id: 'human-task-gateway/missing-required-input',
      async run(t) {
        await activate(t);
        await t.requireFields(humanStep(), ['result']);
        const result = await t.port.recordStepInputs(t.tx, contextFor(PERFORMER), humanStep(), {
          values: {},
        });
        check(!result.ok, 'inputs rejected');
        check(
          result.fieldErrors.some((error) => error.path === 'result'),
          'field error names the missing field',
        );
      },
    },
    {
      id: 'human-task-gateway/no-network-io',
      async run(t) {
        await t.setEligible(humanStep(), [PERFORMER]);
        await t.requireFields(humanStep(), ['result']);
        await assertNoNetworkIo(async () => {
          await t.port.onStepActivated(t.tx, humanStep());
          await t.port.checkActor(t.tx, contextFor(PERFORMER), humanStep(), 'START');
          await t.port.recordStepInputs(t.tx, contextFor(PERFORMER), humanStep(), {
            values: { result: 'PASS' },
          });
          await t.port.onStepClosed(t.tx, humanStep(), { reason: 'COMPLETED', at: at() });
        });
      },
    },
  ];

export function runHumanTaskGatewayContract(
  factory: PortTargetFactory<HumanTaskGatewayContractTarget>,
): Promise<PortCaseResult[]> {
  return runPortContract(HUMAN_TASK_GATEWAY_CASES, factory);
}
