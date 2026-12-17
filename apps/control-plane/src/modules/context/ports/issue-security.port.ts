import type { TrustedContext } from '@procedureos/contracts';

/** A register whose issue security an admin attests, with the Jira project its records live in. */
export type AttestedRegister = {
  readonly registerKey: string;
  /** The project key the register's binding names; resolved to the site's ID by the check. */
  readonly projectKey: string;
};

/** A project's issue security as the checking user read it. */
export type ProjectIssueSecurity = {
  readonly projectId: string;
  readonly scheme: 'NONE' | 'PRESENT';
};

export type IssueSecurityCheckFailure = 'JIRA_ADMIN_REQUIRED' | 'PROJECT_NOT_FOUND' | 'UNAVAILABLE';

/** The check could not answer; nothing may be attested. */
export class IssueSecurityCheckError extends Error {
  readonly code: IssueSecurityCheckFailure;

  constructor(code: IssueSecurityCheckFailure) {
    super(`issue security check failed: ${code}`);
    this.name = 'IssueSecurityCheckError';
    this.code = code;
  }
}

/**
 * The invoking user's own read of each project's issue-security scheme (S15 gateway). Only Jira
 * administrators can read schemes, so anyone else gets `JIRA_ADMIN_REQUIRED`, never "none".
 */
export type IssueSecurityCheck = {
  check(
    ctx: TrustedContext,
    projectKeys: readonly string[],
  ): Promise<Readonly<Record<string, ProjectIssueSecurity>>>;
};
