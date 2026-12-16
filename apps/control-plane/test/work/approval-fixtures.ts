import type { ApprovalOutcome, HumanStepView, Instant } from '@procedureos/contracts';
import type { ApprovalPolicy, ApprovalRecordRecord } from '@procedureos/contracts/work';
import type { AggregateRecord } from '../../src/modules/work/domain/approval-aggregate.js';

/*
 * Approval fixtures for the S11 unit and property suites: a SINGLE policy as the IR adapter builds
 * it, records and an approval step view.
 */

export const STEP_ID = 'stp_01JF0000000000000000000002' as HumanStepView['stepId'];
export const RUN_ID = 'run_01JF0000000000000000000001' as HumanStepView['runId'];

export function singlePolicy(overrides: Partial<ApprovalPolicy> = {}): ApprovalPolicy {
  return {
    mode: 'SINGLE',
    outcomes: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
    commentRequiredFor: ['REJECT', 'REQUEST_CHANGES'],
    slots: [
      { slotKey: 'main', roleKey: 'qualityReviewer', mappingKey: 'supplier-quality', required: 1 },
    ],
    distinctApprovers: true,
    vetoOnReject: true,
    requestChangesResolves: true,
    coversObligationKeys: ['independentQuality'],
    forbidPerformersOf: ['collectContainment'],
    sod: { requesterSelfApproval: 'forbidden', evidencePerformerSoleApproval: 'forbidden' },
    policyHash: `sha256:${'a'.repeat(64)}`,
    ...overrides,
  };
}

const at = (ms: number) => new Date(Date.UTC(2026, 11, 16, 9, 0, 0) + ms).toISOString() as Instant;

/** A 26-character ULID-shaped ID whose order follows `n`. */
export const recordId = (n: number) =>
  `apr_01JF${n.toString(32).toUpperCase().padStart(22, '0')}` as ApprovalRecordRecord['id'];

export function decision(input: {
  readonly n: number;
  readonly outcome: ApprovalOutcome;
  readonly actor: string;
  readonly atMs?: number;
  readonly decisionRevision?: number;
  readonly slotKey?: string;
  readonly stepId?: string;
}): AggregateRecord {
  return {
    id: recordId(input.n),
    stepId: (input.stepId ?? STEP_ID) as AggregateRecord['stepId'],
    recordKind: 'DECISION',
    slotKey: input.slotKey ?? 'main',
    outcome: input.outcome,
    actorAccountId: input.actor,
    decisionRevision: input.decisionRevision ?? 1,
    decidedAt: at(input.atMs ?? input.n),
  };
}

/** The reference package's `qualityReview` node config, as the compiler emits it. */
export const QUALITY_REVIEW_CONFIG = {
  approverRole: 'qualityReviewer',
  mode: 'SINGLE',
  quorum: null,
  sod: { forbidRequester: true, forbidPerformersOf: ['collectContainment'] },
  form: null,
  requireCommentOn: ['REJECT', 'REQUEST_CHANGES'],
} as const;

/** A running run asked for by `requester` (if any) and initiated by `initiator` (else an app). */
export function runOf(who: { readonly requester?: string; readonly initiator?: string }) {
  return {
    state: 'RUNNING',
    initiatedBy:
      who.initiator === undefined ? { type: 'APP' } : { type: 'USER', accountId: who.initiator },
    ...(who.requester === undefined ? {} : { requesterAccountId: who.requester }),
    dataOrigin: 'SYNTHETIC',
    executionRevision: 5,
    decisionRevision: 1,
    obligationRevision: 3,
  } satisfies HumanStepView['run'] as HumanStepView['run'];
}

/** An open approval step on `qualityReview` of a synthetic run. */
export function approvalStep(overrides: Partial<HumanStepView> = {}): HumanStepView {
  return {
    tenantId: 'tnt_01JF0000000000000000000000',
    runId: RUN_ID,
    stepId: STEP_ID,
    stepRevision: 2,
    nodeId: 'qualityReview',
    nodeType: 'approval',
    attempt: 1,
    iteration: 0,
    state: 'WAITING_APPROVAL',
    activationKind: 'GRAPH',
    procedure: {
      procedureId: 'prc_01JF0000000000000000000000',
      procedureKey: 'manufacturing.scoped-supplier-qualification',
      versionId: 'pv_01JF0000000000000000000000',
      versionLabel: '1.0.0',
      displayName: 'Scoped supplier qualification',
    },
    run: runOf({ requester: 'acct-requester', initiator: 'acct-initiator' }),
    node: {
      title: { key: 'pos.fixture.qualityReview.title' },
      assignment: null,
      approval: QUALITY_REVIEW_CONFIG,
      completion: { kind: 'approval' },
      outputs: [],
    },
    obligations: [
      {
        obligationId: 'obl_01JF0000000000000000000001',
        key: 'independentQuality',
        status: 'ACTIVE',
        lifecycle: 'EXECUTION_GATE',
        compatibleSinceDecisionRevision: 1,
      },
      {
        obligationId: 'obl_01JF0000000000000000000002',
        key: 'containment',
        status: 'SATISFIED',
        lifecycle: 'EXECUTION_GATE',
        compatibleSinceDecisionRevision: 1,
      },
    ],
    performerFacts: [],
    visibleVariables: {},
    ...overrides,
  };
}
