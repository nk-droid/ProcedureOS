import type {
  AuthorizationService,
  AuthzFacts,
  IssueStatusCategory,
  Tx,
  TrustedContext,
} from '@procedureos/contracts';
import type { ExecutionIssueLinkRepository } from '../infra/issue-link-repository.js';

/** The run's authorization facts, loaded by the runtime (S10-DR-101); `null` when it has no such run. */
export type IssueLinkRunReader = {
  authzFacts(tx: Tx, ctx: TrustedContext, runId: string): Promise<AuthzFacts | null>;
};

/** What Jira says about an issue now, to a person who can browse it. */
export type VisibleIssue = {
  readonly key: string;
  readonly statusName: string;
  readonly statusCategory: IssueStatusCategory;
};

/**
 * Which of the given Jira issues the caller can browse in Jira, answered as the caller (S15 design
 * §7.4, `jira.visibleIssueIds` with `DISPLAY_READ`). An issue id is never trusted from a request
 * body; this is the proof that the person can see it. Keyed by issue ID; an absent one is not visible.
 */
export type IssueVisibility = {
  visibleIssues(
    ctx: TrustedContext,
    issueIds: readonly string[],
  ): Promise<ReadonlyMap<string, VisibleIssue>>;
};

export type IssueLinkModuleDeps = {
  readonly links: ExecutionIssueLinkRepository;
  readonly runs: IssueLinkRunReader;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /**
   * The browse proof. `linkExecutionToIssue` is only served with it; `getIssueLinks` without it
   * shows every link as `ACCESS_LIMITED` (fail closed).
   */
  readonly issues?: IssueVisibility;
};
