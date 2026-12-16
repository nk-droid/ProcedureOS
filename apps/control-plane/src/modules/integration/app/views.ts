import type { IssueLinkView } from '@procedureos/contracts';
import type { ExecutionIssueLink } from '../infra/issue-link-repository.js';

/**
 * A link as one viewer may see it (S15 design §7.4): the issue key and Jira status only when the
 * viewer can browse the issue, otherwise `ACCESS_LIMITED` with nothing from the issue.
 */
export function issueLinkView(link: ExecutionIssueLink, issueVisible: boolean): IssueLinkView {
  const key = link.jiraIssueKeyCached;
  return {
    linkId: link.id,
    runId: link.runId,
    linkRole: link.linkRole,
    linkState: link.linkState,
    jiraIssueId: link.jiraIssueId,
    viewerAccess: issueVisible ? 'VISIBLE' : 'ACCESS_LIMITED',
    ...(issueVisible && key !== null
      ? {
          issue: {
            key,
            ...(link.lastKnownStatusName === null ? {} : { statusName: link.lastKnownStatusName }),
            ...(link.lastKnownStatusCategory === null
              ? {}
              : { statusCategory: link.lastKnownStatusCategory }),
          },
        }
      : {}),
    ...(link.lastSyncedAt === null ? {} : { lastSyncedAt: link.lastSyncedAt }),
    mirrorNotice: 'JIRA_STATUS_IS_NOT_PROCEDURE_STATE',
    createdAt: link.createdAt,
  };
}
