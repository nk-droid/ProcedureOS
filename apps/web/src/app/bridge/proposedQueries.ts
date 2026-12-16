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

// S13 `getQualificationStatus` (`qualification.read`): the contract types.
export type { GetQualificationStatusParams, QualificationStatusView } from '@procedureos/contracts';

// S11 `getTaskDetail` (`execution.read`, design §4.2): one human step as its participant sees it.
// The server decides who may act (`actions`); the screen never does (S17-DR-018).
export type {
  GetTaskDetailParams,
  TaskActionState,
  TaskApprovalView,
  TaskDetailView,
} from '@procedureos/contracts/work';
