import type { PrefixedId, ProcedureLifecycleState } from '@procedureos/contracts';

/**
 * Owner queries the screens need that the control plane does not serve yet. Each names its owner
 * (design §5.9, PA-17-08); the screens call them through the same typed hooks, tests answer them
 * with harness fakes, and until the owner publishes them the screens show the not-available state.
 * Replace these types with the owner's contract exports when they land.
 */

/** S09 `listProcedureVersions` (`procedure.read`, IF-25): the versions of one procedure, newest first. */
export type ListProcedureVersionsParams = { readonly procedureId: PrefixedId<'prc'> };

export type ProcedureVersionItem = {
  readonly versionId: PrefixedId<'pv'>;
  readonly semver: string;
  readonly state: ProcedureLifecycleState;
  readonly candidateHash: string;
  /** Present once published. */
  readonly artifactHash?: string;
  readonly authorAccountId: string;
  readonly releaseNotes?: string;
  readonly createdAt: string;
  readonly effectiveFrom?: string;
  readonly publishedAt?: string;
  /** The open draft, while the version is still a draft. */
  readonly draftId?: PrefixedId<'drf'>;
  readonly draftRevision?: number;
  /** The newest compilation of the version's draft, for diagnostics and clause provenance. */
  readonly compilationId?: PrefixedId<'cmp'>;
  readonly approvals?: { readonly counted: number; readonly required: number };
};

export type ListProcedureVersionsResult = { readonly items: readonly ProcedureVersionItem[] };

/** S05 `getDecisionExplanation` (`execution.read`, IF-18). The result is the S05 contract. */
export type GetDecisionExplanationParams = { readonly decisionId: PrefixedId<'dec'> };
