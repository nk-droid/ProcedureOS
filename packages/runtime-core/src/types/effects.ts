import type {
  AuditEventInput,
  BlockReason,
  DecisionSuperseded,
  ErrorCode,
  ExecutionCompleted,
  ExecutionStarted,
  ExecutionStateChanged,
  ObligationStatusChanged,
  ObligationsEvaluated,
  StepClosureReason,
  StepStateChanged,
} from '@procedureos/contracts';
import type { ExecState, StepId } from './state.js';

/*
 * What a reduction asks the shell to do (S10 design §2.2): effects run in the same transaction
 * through ports, events go to the outbox and audits to the audit writer.
 */

export type Effect =
  /** Call `HumanTaskGateway.onStepActivated`, then reduce `HUMAN_ACTIVATION` with its result. */
  | { readonly kind: 'ACTIVATE_HUMAN_STEP'; readonly stepId: StepId }
  /** Call `HumanTaskGateway.onStepClosed`. */
  | {
      readonly kind: 'CLOSE_HUMAN_STEP';
      readonly stepId: StepId;
      readonly reason: StepClosureReason;
    }
  /** The auto-transition budget ran out: enqueue `runtime.advance` (S10-DR-082). */
  | { readonly kind: 'REQUEST_ADVANCE' };

type DataOf<E extends { build: (event: never) => unknown }> = Parameters<E['build']>[0] extends {
  data: infer D;
}
  ? D
  : never;

/** An S10 event without its envelope; the shell's outbox writer adds it. */
export type RuntimeEventDraft =
  | { readonly type: 'ExecutionStarted'; readonly data: DataOf<typeof ExecutionStarted> }
  | { readonly type: 'ExecutionStateChanged'; readonly data: DataOf<typeof ExecutionStateChanged> }
  | { readonly type: 'ExecutionCompleted'; readonly data: DataOf<typeof ExecutionCompleted> }
  | { readonly type: 'StepStateChanged'; readonly data: DataOf<typeof StepStateChanged> }
  | { readonly type: 'ObligationsEvaluated'; readonly data: DataOf<typeof ObligationsEvaluated> }
  | { readonly type: 'DecisionSuperseded'; readonly data: DataOf<typeof DecisionSuperseded> }
  | {
      readonly type: 'ObligationStatusChanged';
      readonly data: DataOf<typeof ObligationStatusChanged>;
    };

/** Why the core refused an input. Nothing changes; the pipeline records `CommandRejected`. */
export type RuntimeRejection = {
  readonly code: ErrorCode;
  /** A `RUNTIME_DETAIL_CODES` value or another `CUSTOM:` detail. */
  readonly detail?: string;
  readonly blockReasons?: readonly BlockReason[];
  /** `OBLIGATION_UNSATISFIED`: the keys of the prerequisite obligations still open (SEQ-07). */
  readonly obligationKeys?: readonly string[];
};

export type ReduceOk = {
  readonly ok: true;
  readonly state: ExecState;
  readonly effects: readonly Effect[];
  readonly events: readonly RuntimeEventDraft[];
  readonly audits: readonly AuditEventInput[];
};

export type ReduceResult = ReduceOk | { readonly ok: false; readonly rejection: RuntimeRejection };
