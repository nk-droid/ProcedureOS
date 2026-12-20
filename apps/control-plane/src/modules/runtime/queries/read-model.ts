import {
  READ_PERMISSION_BY_RESOURCE_KIND,
  RUNTIME_COMMANDS,
  STEP_TERMINAL_STATES,
} from '@procedureos/contracts';
import type {
  AuthorizationService,
  BlockReason,
  CapabilityMap,
  ExecutionView,
  ObligationView,
  PermissionKey,
  ResourceRef,
  RuntimeCommandName,
  StepView,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { ExecObligation, ExecRun, ExecStep } from '@procedureos/runtime-core';
import type { RunExtras } from '../repo/query-repository.js';
import type { RunHeader } from '../repo/state-repository.js';

/**
 * What the runtime queries need from S03: capabilities for next actions and hold visibility, and
 * `authorize` for whether a viewer reads the whole run register.
 */
export type RuntimeQueryAuthz = Pick<AuthorizationService, 'getMyCapabilities' | 'authorize'>;

/** The viewer's capabilities on one run, read once per query. */
export type Viewer = {
  readonly allowed: (permission: string) => boolean;
  /** `READ_PERMISSION_BY_RESOURCE_KIND.HOLD`; without it block reasons drop their hold IDs. */
  readonly seesHolds: boolean;
  /** `false` when separation of duties rules the caller out as the run's decider. */
  readonly independent?: boolean;
};

const HOLD_READ = READ_PERMISSION_BY_RESOURCE_KIND.HOLD;

/**
 * The caller's capabilities on `run` (S03 `getMyCapabilities`). They only shape affordances; the
 * commands re-check. If S03 cannot answer, the viewer is denied everything: no next action is
 * offered and hold IDs stay hidden (fail closed).
 */
export async function viewerOf(
  authz: Pick<RuntimeQueryAuthz, 'getMyCapabilities'>,
  tx: Tx,
  trusted: TrustedContext,
  runId: string,
): Promise<Viewer> {
  const ref: ResourceRef = { kind: 'EXECUTION', id: runId };
  let caps: CapabilityMap;
  try {
    caps = await authz.getMyCapabilities(trusted, [ref], { tx });
  } catch {
    return { allowed: () => false, seesHolds: false };
  }
  const actions = caps.resources.find(
    (r) => r.ref.kind === ref.kind && r.ref.id === ref.id,
  )?.actions;
  const allowed = (permission: string) => {
    const key = permission as keyof CapabilityMap['tenant'];
    return (actions?.[key]?.state ?? caps.tenant[key]) === 'ALLOWED';
  };
  return { allowed, seesHolds: HOLD_READ === null || allowed(HOLD_READ) };
}

/** Block reasons as the viewer may see them: hold IDs only with hold read permission. */
export function visibleBlockReasons(
  reasons: readonly BlockReason[],
  viewer: Viewer,
): BlockReason[] {
  if (viewer.seesHolds) return [...reasons];
  return reasons.map((reason) => {
    if (reason.refs.holdIds === undefined) return reason;
    const refs = { ...reason.refs };
    delete refs.holdIds;
    return { ...reason, refs };
  });
}

const TERMINAL_STEP: readonly string[] = STEP_TERMINAL_STATES;

/**
 * Steps a viewer may act on or wait for: not terminal, not locked, not superseded. A locked
 * controlled service action (the qualification decision) is listed too: the control owner may try
 * the decision before the work is done, and the backend refuses it with the open obligations
 * (SEQ-07). It offers no next action while locked.
 */
export function activeSteps(steps: readonly ExecStep[]): ExecStep[] {
  return steps.filter(
    (step) =>
      !TERMINAL_STEP.includes(step.state) &&
      (step.state !== 'LOCKED' || step.nodeType === 'service_action') &&
      step.supersededByStepId === null,
  );
}

const DECIDE = 'qualification.decide' satisfies PermissionKey;

const STEP_ACTIONS: Readonly<Partial<Record<ExecStep['state'], RuntimeCommandName>>> = {
  READY: 'startStep',
  ASSIGNED: 'startStep',
  IN_PROGRESS: 'completeStep',
};

/**
 * The run's next actions for this viewer (S10-DR-101): the step commands the active steps accept.
 * Pause, resume and cancel are not offered yet (PRG-DEC-02). The controlled decision step is
 * `allowed` only for someone who may record the decision: the permission and their independence.
 */
export function nextActions(
  run: ExecRun,
  steps: readonly ExecStep[],
  viewer: Viewer,
): ExecutionView['nextActions'] {
  if (run.state !== 'RUNNING' && run.state !== 'WAITING') return [];
  return steps.flatMap((step) => {
    const kind = STEP_ACTIONS[step.state];
    if (kind === undefined) return [];
    const allowed =
      step.nodeType === 'service_action'
        ? viewer.allowed(DECIDE) && viewer.independent !== false
        : viewer.allowed(RUNTIME_COMMANDS[kind].permission);
    return [{ kind, stepId: step.stepId, allowed }];
  });
}

/** `{ key: value }`, or `{}` for `null`: optional view fields are absent, never `null`. */
const opt = <K extends string, V>(key: K, value: V | null): Partial<Record<K, V>> =>
  (value === null ? {} : { [key]: value }) as Partial<Record<K, V>>;

export function stepView(
  step: ExecStep,
  runId: ExecRun['runId'],
  all: readonly ExecStep[],
  viewer: Viewer,
): StepView {
  const prior = all
    .filter(
      (other) =>
        other.nodeId === step.nodeId &&
        other.tokenKey === step.tokenKey &&
        other.iteration === step.iteration &&
        other.attempt < step.attempt,
    )
    .sort((a, b) => a.attempt - b.attempt)
    .map((other) => other.stepId);
  return {
    stepId: step.stepId,
    runId,
    nodeId: step.nodeId,
    nodeType: step.nodeType,
    tokenKey: step.tokenKey,
    attempt: step.attempt,
    iteration: step.iteration,
    state: step.state,
    revision: step.revision,
    ...opt('outcome', step.outcome),
    blockReasons: visibleBlockReasons(step.blockReasons, viewer),
    activationKind: step.activationKind,
    ...opt('activatedByDecisionId', step.activatedByDecisionId),
    ...opt('assignmentRef', step.assignmentRef),
    ...opt('dueAt', step.dueAt),
    ...opt('readyAt', step.readyAt),
    ...opt('startedAt', step.startedAt),
    ...opt('completedAt', step.completedAt),
    ...opt('completedBy', step.completedBy),
    ...opt('completionBasis', step.completionBasis),
    ...opt('skipReason', step.skipReason),
    ...opt('waiverId', step.waiverId),
    ...opt('supersededByStepId', step.supersededByStepId),
    priorAttemptStepIds: prior,
    exceptionPath: step.exceptionPath,
  };
}

/** Obligation view without its activating facts or governing source (no raw fact values). */
export function obligationView(
  obligation: ExecObligation,
  runId: ExecRun['runId'],
): ObligationView {
  const review = obligation.reviewRequired;
  return {
    obligationId: obligation.obligationId,
    runId,
    key: obligation.key,
    instanceSeq: obligation.instanceSeq,
    lifecycle: obligation.lifecycle,
    applicability: obligation.applicability,
    status: obligation.status,
    activationState: obligation.activationState,
    activatedByDecisionId: obligation.activatedByDecisionId,
    activatedAt: obligation.activatedAt,
    activatedObligationRevision: obligation.activatedObligationRevision,
    ...opt('activatingRuleId', obligation.activatingRuleId),
    ...opt('evidenceContractRef', obligation.evidenceContractRef),
    ...opt('approvalRoleKey', obligation.approvalRoleKey),
    ...opt('nodeId', obligation.nodeId),
    waivable: obligation.waivable,
    reusePolicy: obligation.reusePolicy,
    currentDecisionId: obligation.currentDecisionId,
    ...opt('satisfiedAt', obligation.satisfied?.at ?? null),
    ...opt(
      'reviewRequired',
      review === null
        ? null
        : { at: review.at, decisionId: review.decisionId, reason: review.reason },
    ),
    ...opt('retiredAt', obligation.status === 'RETIRED' ? obligation.statusChangedAt : null),
    ...opt('waiverId', obligation.waiverId),
    trackedOnQualification: obligation.trackedOnQualification,
    statusChangedAt: obligation.statusChangedAt,
  };
}

function obligationCounts(obligations: readonly ExecObligation[]): ExecutionView['obligations'] {
  const counts = {
    active: 0,
    requiresReview: 0,
    satisfied: 0,
    waived: 0,
    retired: 0,
    transferred: 0,
    breached: 0,
  };
  const field = {
    ACTIVE: 'active',
    REQUIRES_REVIEW: 'requiresReview',
    SATISFIED: 'satisfied',
    WAIVED: 'waived',
    RETIRED: 'retired',
    TRANSFERRED: 'transferred',
    BREACHED: 'breached',
  } as const;
  for (const obligation of obligations) counts[field[obligation.status]] += 1;
  return counts;
}

/** `getExecution` (S10-DR-101): pinned version and hash, revisions, summaries and next actions. */
export function executionView(
  header: RunHeader,
  state: {
    readonly run: ExecRun;
    readonly steps: readonly ExecStep[];
    readonly obligations: readonly ExecObligation[];
  },
  extras: RunExtras,
  viewer: Viewer,
): ExecutionView {
  const { run } = state;
  const active = activeSteps(state.steps);
  const scope =
    header.qualificationScopeVersionId === null || header.scopeHash === null
      ? null
      : { scopeVersionId: header.qualificationScopeVersionId, scopeHash: header.scopeHash };
  return {
    runId: run.runId,
    procedure: {
      id: run.procedureId,
      key: run.procedureKey,
      versionId: run.procedureVersionId,
      versionLabel: run.versionLabel,
      artifactHash: run.artifactHash,
    },
    state: run.state,
    blockReasons: visibleBlockReasons(run.blockReasons, viewer),
    dataOrigin: run.dataOrigin,
    ...opt('namespace', header.namespace),
    revisions: { ...run.revisions },
    ...opt('scope', scope),
    ...opt('authorityMode', header.authorityMode),
    ...opt('currentDecision', extras.currentDecision ?? null),
    ...opt('lastCheckpoint', extras.lastCheckpoint ?? null),
    obligations: obligationCounts(state.obligations),
    activeSteps: active.map((step) => ({
      stepId: step.stepId,
      nodeId: step.nodeId,
      nodeType: step.nodeType,
      state: step.state,
      ...opt('dueAt', step.dueAt),
      blockReasons: visibleBlockReasons(step.blockReasons, viewer),
    })),
    nextActions: nextActions(run, active, viewer),
    ...opt(
      'finalDecisionAck',
      run.finalDecisionAck === null
        ? null
        : {
            qualificationRecordId: run.finalDecisionAck.qualificationRecordId,
            status: run.finalDecisionAck.status,
            at: run.finalDecisionAck.at,
          },
    ),
    ...opt('linkedIssueRef', extras.linkedIssueRef ?? null),
    ...opt('startedAt', run.startedAt),
    ...opt('completedAt', run.completedAt),
    ...opt(
      'terminal',
      run.terminal === null ? null : { outcome: run.terminal.outcome, at: run.terminal.at },
    ),
    ...opt('scopeDimensions', extras.scopeDimensions ?? null),
  } as ExecutionView;
}
