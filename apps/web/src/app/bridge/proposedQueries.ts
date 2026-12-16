import type { ApprovalOutcome, PrefixedId, StepState } from '@procedureos/contracts';
import type { FormDefinition } from '@procedureos/contracts/work';

/**
 * Owner queries the screens read, with the types the owners publish in `@procedureos/contracts`
 * (design §5.9, PA-17-08). The screens call them through the same typed hooks and tests answer
 * them with harness fakes; where a deployment does not serve one yet, the screen shows the
 * not-available state. `getProcedureVersionDiff` (S09, over S06's semantic diff) needs the stored
 * IR of published versions to be wired.
 */

/** S09 `listProcedureVersions` (`procedure.read`, IF-25): the versions of one procedure, newest first. */
export type {
  GetProcedureVersionDiffParams,
  ListProcedureVersionsParams,
  ListProcedureVersionsResult,
  ProcedureVersionDiffChange,
  ProcedureVersionDiffView,
  ProcedureVersionItem,
} from '@procedureos/contracts';

/** S05 `getDecisionExplanation` (`execution.read`, IF-18). The result is the S05 contract. */
export type { GetDecisionExplanationParams } from '@procedureos/contracts';

// ---- Human work reads (T17-022, T17-024): second UI agent; keep this block last. ----

/**
 * S11 `getTaskDetail` (`execution.read`, design §4.2): one human step as its participant sees it.
 * The contract package does not publish the result yet; the server decides who may act
 * (`actions`), the screen never does (S17-DR-018).
 */
export type GetTaskDetailParams = { readonly stepId: PrefixedId<'stp'> };

export type TaskActionState = {
  readonly allowed: boolean;
  /** Why not, as the server's reason code (for example `NOT_ASSIGNEE`, `SOD_VIOLATION`). */
  readonly reasonCode?: string;
};

export type TaskApprovalView = {
  readonly mode: 'SINGLE';
  /** Outcomes the policy offers (S11-DR-025). */
  readonly outcomes: readonly ApprovalOutcome[];
  /** Outcomes that need a comment. */
  readonly commentRequiredFor: readonly ApprovalOutcome[];
  readonly roleKey: string;
  readonly resolved: boolean;
  readonly outcome?: ApprovalOutcome;
};

export type TaskDetailView = {
  readonly stepId: PrefixedId<'stp'>;
  readonly runId: PrefixedId<'run'>;
  /** Technical: shown only under "Technical details". */
  readonly nodeId: string;
  readonly nodeType: 'human_task' | 'approval' | 'evidence_collection';
  readonly state: StepState;
  readonly stepRevision: number;
  readonly title: string;
  readonly instructions?: string;
  readonly dueAt?: string;
  readonly form?: {
    readonly formId: PrefixedId<'frm'>;
    readonly definitionHash: string;
    readonly definition: FormDefinition;
  };
  readonly actions: { readonly complete: TaskActionState; readonly decide: TaskActionState };
  /** Present for approval steps. */
  readonly approval?: TaskApprovalView;
  /** Present once the step is closed. */
  readonly closedAt?: string;
};
