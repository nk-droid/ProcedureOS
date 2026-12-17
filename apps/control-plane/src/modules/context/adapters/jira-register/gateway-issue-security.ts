import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import { formatInstant } from '@procedureos/contracts';
import type { Clock, TrustedContext } from '@procedureos/contracts';
import { IssueSecurityCheckError } from '../../ports/issue-security.port.js';
import type { IssueSecurityCheck, ProjectIssueSecurity } from '../../ports/issue-security.port.js';

export type IssueSecurityJiraClients = (
  call: GatewayCall,
) => Pick<JiraClient, 'getProject' | 'getProjectIssueSecurity'>;

/** Time the whole check may take inside the command's transaction. */
export const ISSUE_SECURITY_CHECK_BUDGET_MS = 4_000;

const DENIED: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'SOURCE_ACCESS_DENIED',
]);

/**
 * The attestation's check over the S15 gateway (T05-016 thin): each project key is resolved to
 * the site's project as the user, then the project's issue-security schemes are read as the user.
 * Jira lets only administrators read schemes (live probe 2026-12-18, SPK-03 Q04), so a refusal is
 * `JIRA_ADMIN_REQUIRED`; a missing project is `PROJECT_NOT_FOUND`; anything else is `UNAVAILABLE`.
 */
export function gatewayIssueSecurityCheck(deps: {
  readonly jira: IssueSecurityJiraClients;
  readonly clock: Clock;
  readonly budgetMs?: number;
}): IssueSecurityCheck {
  return {
    async check(ctx: TrustedContext, projectKeys: readonly string[]) {
      if (ctx.principal.type !== 'USER') throw new IssueSecurityCheckError('JIRA_ADMIN_REQUIRED');
      const deadlineAt = formatInstant(
        new Date(Date.parse(deps.clock.now()) + (deps.budgetMs ?? ISSUE_SECURITY_CHECK_BUDGET_MS)),
      );
      const client = deps.jira({
        ctx,
        operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
        as: 'USER',
        deadlineAt,
      });
      const out: Record<string, ProjectIssueSecurity> = {};
      for (const key of projectKeys) {
        let projectId: string;
        try {
          projectId = (await client.getProject(key)).project.id;
        } catch (error) {
          if (error instanceof GatewayError && error.code === 'NOT_FOUND') {
            throw new IssueSecurityCheckError('PROJECT_NOT_FOUND');
          }
          throw failure(error);
        }
        try {
          const { scheme } = await client.getProjectIssueSecurity(projectId);
          out[key] = { projectId, scheme };
        } catch (error) {
          throw failure(error);
        }
      }
      return out;
    },
  };
}

function failure(error: unknown): IssueSecurityCheckError {
  if (error instanceof GatewayError && DENIED.has(error.code)) {
    return new IssueSecurityCheckError('JIRA_ADMIN_REQUIRED');
  }
  return new IssueSecurityCheckError('UNAVAILABLE');
}
