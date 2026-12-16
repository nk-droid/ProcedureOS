import type { AuthorizationService, AuthzFacts, Tx, TrustedContext } from '@procedureos/contracts';
import type { ExecutionIssueLinkRepository } from '../infra/issue-link-repository.js';

/** The run's authorization facts, loaded by the runtime (S10-DR-101); `null` when it has no such run. */
export type IssueLinkRunReader = {
  authzFacts(tx: Tx, ctx: TrustedContext, runId: string): Promise<AuthzFacts | null>;
};

/**
 * Which of the given Jira issues the caller can browse in Jira, answered as the caller (S15 design
 * §7.4, `jira.visibleIssueIds` with `DISPLAY_READ`). An issue id is never trusted from a request
 * body; this is the proof that the person can see it.
 */
export type IssueVisibility = {
  visibleIssueIds(ctx: TrustedContext, issueIds: readonly string[]): Promise<ReadonlySet<string>>;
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
