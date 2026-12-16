import type { PrefixedId } from '@procedureos/contracts';

/**
 * Owner queries the screens need that the control plane does not serve yet. Each names its owner
 * (design §5.9, PA-17-08); the screens call them through the same typed hooks, tests answer them
 * with harness fakes, and until the owner publishes them the screens show the not-available state.
 * Replace these types with the owner's contract exports when they land.
 */

/** S09 `listProcedureVersions` (`procedure.read`, IF-25): the versions of one procedure, newest first. */
export type {
  ListProcedureVersionsParams,
  ListProcedureVersionsResult,
  ProcedureVersionItem,
} from '@procedureos/contracts';

/** S05 `getDecisionExplanation` (`execution.read`, IF-18). The result is the S05 contract. */
export type GetDecisionExplanationParams = { readonly decisionId: PrefixedId<'dec'> };
