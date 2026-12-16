import type {
  ActivatedObligation,
  ActorCheck,
  ApprovalOutcome,
  BlockReason,
  BlockReasonCode,
  ControlledActionClearance,
  ControlledStepOutcome,
  DispositionCheck,
  EvidenceGateResult,
  ExecutionPrincipalRef,
  HumanActivationResult,
  PrefixedId,
  QualificationDisposition,
  RuntimeCheckpointKind,
  RuntimeTypedValue,
  Sha256,
  StepInputResult,
} from '@procedureos/contracts';
import type { DecisionId, ObligationId, StepId } from './state.js';

/*
 * What one reduction applies (S10 design §5.5.1). The shell gathers every guard fact first —
 * ports, authorization, holds, evidence — and passes them in; the core never calls out. A missing
 * guard fact fails closed.
 */

/** A decision the shell has evaluated and recorded, ready to apply (S10-DR-024/026). */
export type DecisionApplication = {
  readonly decisionId: DecisionId;
  readonly route: string;
  readonly matchedRuleIds: readonly string[];
  readonly permittedDispositions: readonly QualificationDisposition[];
  readonly activatedObligations: readonly ActivatedObligation[];
  readonly scopeVersionId: string | null;
  readonly snapshotId: PrefixedId<'css'> | null;
};

/** Facts the shell gathers before `completeStep` (S10 design §5.2 S7, S10-DR-050/068). */
export type CompleteStepGuards = {
  readonly actor: ActorCheck;
  readonly inputs: StepInputResult | null;
  /** Holds active for `STEP_COMPLETION` on this step. */
  readonly activeHoldCount: number;
  /** Every active hold permits evidence collection (evidence nodes only). */
  readonly holdsPermitEvidenceCollection: boolean;
  /** One result per obligation with an evidence contract linked to the step. */
  readonly evidence: readonly EvidenceGateResult[];
  /** The current decision's qualification scope, recorded on the obligations it satisfies. */
  readonly scopeVersionId: string | null;
};

export type RuntimeInput =
  /** A checkpoint committed a new decision (E2, ACC-019). */
  | {
      readonly kind: 'APPLY_DECISION';
      readonly decision: DecisionApplication;
      readonly checkpointKind: RuntimeCheckpointKind;
    }
  /** A checkpoint failed or the scope is unresolved (E3). */
  | { readonly kind: 'RUN_BLOCKED'; readonly reasons: readonly BlockReason[] }
  /** A checkpoint succeeded without a new decision, or the scope resolved (E4). */
  | { readonly kind: 'RUN_BLOCK_CLEARED'; readonly codes: readonly BlockReasonCode[] }
  /** S11's answer to `onStepActivated` (S4/S5). */
  | {
      readonly kind: 'HUMAN_ACTIVATION';
      readonly stepId: StepId;
      readonly result: HumanActivationResult;
    }
  | {
      readonly kind: 'START_STEP';
      readonly stepId: StepId;
      readonly expectedStepRevision: number;
      readonly actor: ActorCheck;
      readonly by: ExecutionPrincipalRef;
    }
  | {
      readonly kind: 'COMPLETE_STEP';
      readonly stepId: StepId;
      readonly expectedStepRevision: number;
      readonly outcome: string | null;
      readonly by: ExecutionPrincipalRef;
      readonly outputs: Readonly<Record<string, RuntimeTypedValue>>;
      readonly inputHash: Sha256;
      readonly guards: CompleteStepGuards;
    }
  | {
      readonly kind: 'APPROVAL_OUTCOME';
      readonly stepId: StepId;
      readonly outcome: ApprovalOutcome;
      readonly approvalRecordIds: readonly string[];
      readonly clearance: ControlledActionClearance;
      readonly by: ExecutionPrincipalRef;
    }
  | {
      readonly kind: 'CONTROLLED_STEP_COMPLETED';
      readonly stepId: StepId;
      readonly outcome: ControlledStepOutcome;
      readonly clearance: ControlledActionClearance;
      readonly check: DispositionCheck;
      readonly by: ExecutionPrincipalRef;
    }
  /** S11 found no eligible assignee (S13). */
  | { readonly kind: 'STEP_BLOCKED'; readonly stepId: StepId; readonly reason: BlockReason }
  /** S11 restored eligibility (S14). */
  | {
      readonly kind: 'STEP_BLOCK_CLEARED';
      readonly stepId: StepId;
      readonly code: BlockReasonCode;
      readonly activation: HumanActivationResult;
    }
  /** An approved waiver for waivable obligations (S12 `WaiverDecided`). */
  | {
      readonly kind: 'OBLIGATIONS_WAIVED';
      readonly obligationIds: readonly ObligationId[];
      readonly waiverId: PrefixedId<'wvr'>;
    }
  /** System advance: run auto-transitions to quiescence. */
  | { readonly kind: 'ADVANCE' };

export type RuntimeInputKind = RuntimeInput['kind'];
