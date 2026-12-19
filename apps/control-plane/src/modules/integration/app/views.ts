import type { IssueLinkView } from '@procedureos/contracts';
import type { ExecutionIssueLink } from '../infra/issue-link-repository.js';
import type { VisibleIssue } from './ports.js';

/**
 * A link as one viewer may see it (S15 design §7.4): the issue key and Jira status only when the
 * viewer can browse the issue, otherwise `ACCESS_LIMITED` with nothing from the issue. Both come
 * from the viewer's own read of the issue, never from the stored mirror, which a sync may not have
 * filled yet.
 */
export function issueLinkView(
  link: ExecutionIssueLink,
  issue: VisibleIssue | undefined,
): IssueLinkView {
  return {
    linkId: link.id,
    runId: link.runId,
    linkRole: link.linkRole,
    linkState: link.linkState,
    jiraIssueId: link.jiraIssueId,
    viewerAccess: issue === undefined ? 'ACCESS_LIMITED' : 'VISIBLE',
    ...(issue === undefined
      ? {}
      : {
          issue: {
            key: issue.key,
            statusName: issue.statusName,
            statusCategory: issue.statusCategory,
          },
        }),
    ...(link.lastSyncedAt === null ? {} : { lastSyncedAt: link.lastSyncedAt }),
    mirrorNotice: 'JIRA_STATUS_IS_NOT_PROCEDURE_STATE',
    createdAt: link.createdAt,
  };
}
