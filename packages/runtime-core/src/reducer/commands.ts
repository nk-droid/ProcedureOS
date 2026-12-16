import { RUNTIME_DETAIL_CODES, sha256Canonical } from '@procedureos/contracts';
import type {
  BlockReason,
  BlockReasonCode,
  ControlledActionClearance,
  EvidenceGateResult,
  HumanActivationResult,
  PrefixedId,
  RuntimeTypedValue,
  StepState,
} from '@procedureos/contracts';
import { blockReason, mergeBlockReasons, withoutCodes } from '../blocks/reasons.js';
import { missingPrerequisites } from '../completion/prerequisites.js';
import { EXCEPTION_TOKENS, defaultOutcome } from '../graph/traverse.js';
import { resolveStepTransition } from '../machine/step.js';
import type { EvidenceGateSummary } from '../machine/step.js';
import {
  assertObligationTransition,
  isTerminalObligationStatus,
} from '../obligations/transitions.js';
import type { RuntimeRejection } from '../types/effects.js';
import type { RuntimeInput } from '../types/inputs.js';
import type { RuntimeNode } from '../types/ir-view.js';
import type { ExecObligation, ExecStep, ObligationSatisfaction, StepId } from '../types/state.js';
import { basisOf, blockStep, closeHuman, follow, isHumanNode, waiveStep } from './graph.js';
import { reject } from './work.js';
import type { Work } from './work.js';

/*
 * Step-level inputs (T10-014, design §5.2, §5.5.3): S11 activation results, start/complete,
 * approval outcomes, controlled completions, system blocks and waivers. Every guard fact comes in
 * the input; a refused transition returns the S10-DR-064 rejection and changes nothing.
 */

type Input<K extends RuntimeInput['kind']> = Extract<RuntimeInput, { kind: K }>;
type Located = { readonly step: ExecStep; readonly node: RuntimeNode };

const ACTIONABLE: readonly StepState[] = [
  'READY',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_APPROVAL',
  'WAITING_EXTERNAL',
];

function locate(w: Work, stepId: StepId): Located | RuntimeRejection {
  const step = w.step(stepId);
  const node = step === undefined ? undefined : w.node(step.nodeId);
  if (step === undefined || node === undefined) return reject('NOT_FOUND');
  return { step, node };
}

/**
 * The step an actor acts on, once its prerequisite obligations are met: open gates activated
 * elsewhere are `OBLIGATION_UNSATISFIED` with their keys (SEQ-07), before the step's own state.
 */
function locateActionable(w: Work, stepId: StepId): Located | RuntimeRejection {
  const found = locate(w, stepId);
  if (isRejection(found)) return found;
  const missing = missingPrerequisites(w.ir, w.obligations, found.node);
  if (missing.length === 0) return found;
  return {
    code: 'OBLIGATION_UNSATISFIED',
    detail: 'CUSTOM:PREREQUISITE_OBLIGATIONS_OPEN',
    obligationKeys: [...new Set(missing.map((o) => o.key))],
  };
}

const isRejection = (value: Located | RuntimeRejection): value is RuntimeRejection =>
  'code' in value;

/** Obligations a step exists to satisfy: open instances bound to its node. */
const linkedTo = (w: Work, step: ExecStep) =>
  w.obligations.filter((o) => o.nodeId === step.nodeId && !isTerminalObligationStatus(o.status));

function satisfy(
  w: Work,
  obligations: readonly ExecObligation[],
  by: ObligationSatisfaction['by'],
  scopeVersionId: string | null,
): void {
  const decisionId = w.run.currentDecisionId;
  if (decisionId === null) return;
  for (const o of obligations) {
    if (!assertObligationTransition(o, 'SATISFIED', 'WORK_SATISFIED').ok) continue;
    w.putObligation(
      {
        ...o,
        status: 'SATISFIED',
        satisfied: {
          at: w.now,
          decisionId,
          obligationRevision: w.nextObligationRevision,
          supportingFactsHash: o.activatingFacts.valuesHash,
          scopeVersionId,
          by,
        },
        reviewRequired: null,
        statusChangedAt: w.now,
      },
      'WORK_SATISFIED',
    );
  }
}

/** S11's activation answer for a `READY` step (S4/S5), or a block when nobody is eligible. */
function activate(
  w: Work,
  { step, node }: Located,
  result: HumanActivationResult,
): RuntimeRejection | null {
  if (result.status === 'NO_ELIGIBLE_ASSIGNEE') {
    blockStep(w, step, [
      blockReason('PREREQUISITE_INCOMPLETE', {
        nextAction: 'CONTACT_ROLE',
        responsibleRoleKey: node.assignmentRole,
        refs: { stepIds: [step.stepId] },
      }),
    ]);
    return null;
  }
  const t = resolveStepTransition(step.state, 'ACTIVATED', {
    nodeType: step.nodeType,
    activation: result.status,
  });
  if (!t.ok) return reject(t.code, t.detail);
  if (t.to === 'RESUME' || t.to === 'UNCHANGED') return reject('INTERNAL_ERROR');
  const [assignment] = result.assignmentIds;
  w.putStep(
    {
      ...step,
      state: t.to,
      assignmentRef: assignment === undefined ? null : (assignment as PrefixedId<'asg'>),
      dueAt: result.dueAt ?? null,
    },
    'ACTIVATED',
  );
  return null;
}

export function humanActivation(w: Work, input: Input<'HUMAN_ACTIVATION'>) {
  const found = locate(w, input.stepId);
  if (isRejection(found)) return found;
  if (found.step.state !== 'READY') return null; // already activated or moved on
  return activate(w, found, input.result);
}

export function startStep(w: Work, input: Input<'START_STEP'>): RuntimeRejection | null {
  const found = locateActionable(w, input.stepId);
  if (isRejection(found)) return found;
  const { step } = found;
  const t = resolveStepTransition(step.state, 'START_STEP', {
    nodeType: step.nodeType,
    runState: w.run.state,
    actor: input.actor,
    stepRevisionCurrent: input.expectedStepRevision === step.revision,
  });
  if (!t.ok) return reject(t.code, t.detail);
  w.putStep({ ...step, state: 'IN_PROGRESS', startedAt: w.now }, 'START_STEP');
  return null;
}

function evidenceSummary(
  linked: readonly ExecObligation[],
  results: readonly EvidenceGateResult[],
): EvidenceGateSummary {
  if (linked.some((o) => o.status === 'REQUIRES_REVIEW')) return 'OBLIGATION_REQUIRES_REVIEW';
  for (const o of linked) {
    if (o.status !== 'ACTIVE' || o.evidenceContractRef === null) continue;
    const result = results.find((r) => r.obligationId === o.obligationId);
    if (result === undefined) return 'EVIDENCE_MISSING';
    if (result.outcome !== 'NOT_SATISFIED') continue;
    return result.blockReason === 'OBLIGATION_REQUIRES_REVIEW' ||
      result.blockReason === 'EVIDENCE_NOT_ACCEPTED'
      ? result.blockReason
      : 'EVIDENCE_MISSING';
  }
  return 'SATISFIED';
}

const CONTROLLED_ELSEWHERE = [
  'APPROVAL_DECISION',
  'QUALIFICATION_DECISION',
  'EXTERNAL_APPLICATION',
];

export function completeStep(w: Work, input: Input<'COMPLETE_STEP'>): RuntimeRejection | null {
  const found = locateActionable(w, input.stepId);
  if (isRejection(found)) return found;
  const { step, node } = found;
  const guards = input.guards;
  const outcome = input.outcome ?? defaultOutcome(node);
  const failed = EXCEPTION_TOKENS.includes(outcome);
  const linked = linkedTo(w, step);
  const t = resolveStepTransition(step.state, 'COMPLETE_STEP', {
    nodeType: step.nodeType,
    runState: w.run.state,
    decisionBound:
      node.controlledAction !== null && CONTROLLED_ELSEWHERE.includes(node.controlledAction),
    actor: guards.actor,
    stepRevisionCurrent: input.expectedStepRevision === step.revision,
    inputsValid: guards.inputs === null || guards.inputs.ok,
    holdsBlocking:
      guards.activeHoldCount > 0 &&
      !(node.type === 'evidence_collection' && guards.holdsPermitEvidenceCollection),
    evidence: failed ? 'SATISFIED' : evidenceSummary(linked, guards.evidence),
  });
  if (!t.ok) return reject(t.code, t.detail);
  if (node.outcomes.length > 0 && !node.outcomes.includes(outcome)) {
    return reject('VALIDATION_FAILED', 'CUSTOM:OUTCOME_NOT_DECLARED');
  }
  const assessmentIds = guards.evidence.flatMap((r) => r.accepted.map((a) => a.assessmentId));
  const done: ExecStep = {
    ...step,
    state: 'COMPLETED',
    outcome,
    completedAt: w.now,
    completedBy: input.by,
    completionBasis: basisOf(
      w,
      assessmentIds.length === 0
        ? {}
        : { evidenceAssessmentIds: assessmentIds as PrefixedId<'eva'>[] },
    ),
  };
  w.putStep(done, 'COMPLETE_STEP');
  if (!failed) {
    const by = {
      stepId: step.stepId,
      ...(assessmentIds.length === 0 ? {} : { evidenceAssessmentIds: assessmentIds }),
    };
    satisfy(w, linked, by, guards.scopeVersionId);
  }
  writeOutputs(w, step, node, input.outputs);
  closeHuman(w, done, 'COMPLETED');
  follow(w, done);
  return null;
}

/** A completed node's outputs as variables `<nodeId>.<name>` (`nodes.<id>.output.<name>`). */
function writeOutputs(
  w: Work,
  step: ExecStep,
  node: RuntimeNode,
  outputs: Readonly<Record<string, RuntimeTypedValue>>,
): void {
  for (const [name, value] of Object.entries(outputs)) {
    const key = `${node.id}.${name}`;
    const prior = w.variables[key];
    const valueHash = sha256Canonical(value);
    if (prior?.valueHash === valueHash) continue;
    w.variables[key] = {
      key,
      version: (prior?.version ?? 0) + 1,
      value,
      valueHash,
      sensitivity: prior?.sensitivity ?? 'INTERNAL',
      source: 'NODE_OUTPUT',
      writtenByStepId: step.stepId,
      decisionId: w.run.currentDecisionId,
    };
  }
}

/** The clearance was computed against the run as it is now (S10-DR-050). */
function clearanceCurrent(w: Work, clearance: ControlledActionClearance, step: ExecStep): boolean {
  return (
    clearance.runId === w.run.runId &&
    clearance.decisionId === w.run.currentDecisionId &&
    clearance.decisionRevision === w.run.revisions.decision &&
    clearance.obligationRevision === w.run.revisions.obligation &&
    (clearance.stepId === undefined || clearance.stepId === step.stepId)
  );
}

export function approvalOutcome(
  w: Work,
  input: Input<'APPROVAL_OUTCOME'>,
): RuntimeRejection | null {
  const found = locateActionable(w, input.stepId);
  if (isRejection(found)) return found;
  const { step } = found;
  const t = resolveStepTransition(step.state, 'APPROVAL_OUTCOME', {
    nodeType: step.nodeType,
    runState: w.run.state,
    approvalOutcome: input.outcome,
    clearanceCurrent: clearanceCurrent(w, input.clearance, step),
  });
  if (!t.ok) return reject(t.code, t.detail);
  const done: ExecStep = {
    ...step,
    state: 'COMPLETED',
    outcome: input.outcome,
    completedAt: w.now,
    completedBy: input.by,
    completionBasis: basisOf(w, {
      checkpointId: input.clearance.checkpointId,
      approvalRecordIds: input.approvalRecordIds as PrefixedId<'apr'>[],
    }),
  };
  w.putStep(done, 'APPROVAL_OUTCOME');
  if (input.outcome === 'APPROVE') {
    satisfy(
      w,
      linkedTo(w, step),
      { stepId: step.stepId, approvalRecordIds: input.approvalRecordIds },
      input.clearance.scope?.scopeVersionId ?? null,
    );
  }
  closeHuman(w, done, 'OUTCOME_RESOLVED');
  follow(w, done);
  return null;
}

/** S13 recorded a qualification decision or its external application (E16, design §5.5.6). */
export function controlledStepCompleted(
  w: Work,
  input: Input<'CONTROLLED_STEP_COMPLETED'>,
): RuntimeRejection | null {
  const found = locateActionable(w, input.stepId);
  if (isRejection(found)) return found;
  const { step, node } = found;
  if (w.run.state === 'PAUSED') {
    return reject('STEP_NOT_ACTIONABLE', RUNTIME_DETAIL_CODES.EXECUTION_PAUSED);
  }
  if (!ACTIONABLE.includes(step.state) || node.controlledAction !== input.outcome.kind) {
    return reject('STEP_NOT_ACTIONABLE');
  }
  if (!clearanceCurrent(w, input.clearance, step)) return reject('DECISION_SUPERSEDED');
  if (!input.check.allowed) return reject(input.check.code ?? 'DISPOSITION_NOT_PERMITTED');
  const outcome = input.outcome;
  const result = outcome.kind === 'QUALIFICATION_DECISION' ? outcome.disposition : outcome.status;
  // A service-action node routes on `SUCCEEDED` and reads the disposition from its output.
  const token =
    !node.outcomes.includes(result) && node.outcomes.includes('SUCCEEDED') ? 'SUCCEEDED' : result;
  const done: ExecStep = {
    ...step,
    state: 'COMPLETED',
    outcome: token,
    completedAt: w.now,
    completedBy: input.by,
    completionBasis: basisOf(w, {
      checkpointId: input.clearance.checkpointId,
      ...(outcome.kind === 'QUALIFICATION_DECISION'
        ? { qualificationRecordId: outcome.qualificationRecordId as PrefixedId<'qlr'> }
        : {}),
    }),
  };
  w.putStep(done, 'CONTROLLED_STEP_COMPLETED');
  if (outcome.kind === 'QUALIFICATION_DECISION') {
    writeOutputs(w, step, node, {
      disposition: { t: 'enum', v: outcome.disposition },
      qualificationRecordId: { t: 'string', v: outcome.qualificationRecordId },
    });
  }
  const ack = w.run.finalDecisionAck;
  if (outcome.kind === 'QUALIFICATION_DECISION') {
    const external = input.check.externalApplication;
    w.run = {
      ...w.run,
      finalDecisionAck: {
        qualificationRecordId: outcome.qualificationRecordId as PrefixedId<'qlr'>,
        authorityMode: input.check.authorityMode,
        status: external.required ? external.status : 'INTERNAL_RECORDED',
        at: w.now,
      },
    };
    const handedOff = new Set(input.check.conditionHandoffs.map((h) => h.obligationKey));
    for (const o of w.obligations) {
      if (o.lifecycle !== 'QUALIFICATION_CONDITION' || !handedOff.has(o.key)) continue;
      if (o.status !== 'ACTIVE' || o.trackedOnQualification) continue;
      w.putObligation({ ...o, trackedOnQualification: true }, 'CONDITION_HANDOFF');
    }
  } else if (ack !== null) {
    w.run = { ...w.run, finalDecisionAck: { ...ack, status: outcome.status, at: w.now } };
  }
  closeHuman(w, done, 'COMPLETED');
  follow(w, done);
  return null;
}

export function stepBlocked(w: Work, input: Input<'STEP_BLOCKED'>): RuntimeRejection | null {
  const found = locate(w, input.stepId);
  if (isRejection(found)) return found;
  const { step } = found;
  const reasons: BlockReason[] =
    step.state === 'BLOCKED'
      ? mergeBlockReasons(step.blockReasons, [input.reason])
      : [input.reason];
  if (step.state !== 'BLOCKED' && !ACTIONABLE.includes(step.state)) return null;
  blockStep(w, step, reasons);
  return null;
}

export function stepBlockCleared(
  w: Work,
  input: Input<'STEP_BLOCK_CLEARED'>,
): RuntimeRejection | null {
  const found = locate(w, input.stepId);
  if (isRejection(found)) return found;
  const { step } = found;
  if (step.state !== 'BLOCKED') return null;
  const codes: readonly BlockReasonCode[] = [input.code];
  const remaining = withoutCodes(step.blockReasons, codes);
  if (remaining.length > 0) {
    w.putStep({ ...step, blockReasons: remaining });
    return null;
  }
  const resumeState = step.blockReasons[0]?.resumeState ?? 'READY';
  const t = resolveStepTransition('BLOCKED', 'BLOCK_CLEARED', { resumeState, blockReasonCount: 0 });
  if (!t.ok) return reject(t.code, t.detail);
  const resumed: ExecStep = { ...step, state: resumeState, blockReasons: [] };
  w.putStep(resumed, 'BLOCK_CLEARED');
  if (resumeState === 'READY' && isHumanNode(step.nodeType)) {
    return activate(w, { ...found, step: resumed }, input.activation);
  }
  return null;
}

/** An approved waiver (S12): waivable obligations become `WAIVED`, then their steps (S15). */
export function obligationsWaived(
  w: Work,
  input: Input<'OBLIGATIONS_WAIVED'>,
): RuntimeRejection | null {
  const targets: ExecObligation[] = [];
  for (const id of input.obligationIds) {
    const o = w.obligations.find((x) => x.obligationId === id);
    if (o === undefined) return reject('NOT_FOUND');
    if (o.status === 'WAIVED' && o.waiverId === input.waiverId) continue;
    const check = assertObligationTransition(o, 'WAIVED', 'WAIVER_APPROVED');
    if (!check.ok) return reject(check.code, check.detail);
    targets.push(o);
  }
  for (const o of targets) {
    w.putObligation(
      { ...o, status: 'WAIVED', waiverId: input.waiverId, statusChangedAt: w.now },
      'WAIVER_APPROVED',
    );
  }
  const waivedNodes = new Set(targets.map((o) => o.nodeId));
  for (const step of [...w.steps]) {
    if (!waivedNodes.has(step.nodeId) || step.state === 'LOCKED') continue;
    waiveStep(w, step, input.waiverId);
  }
  return null;
}
