import { INTEGRATION_COMMANDS, LinkExecutionToIssuePayload } from '@procedureos/contracts';
import type { LinkExecutionToIssueResult } from '@procedureos/contracts';
import { DomainRejection, defineCommand } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { IssueLinkService } from './issue-link-service.js';
import type { IssueLinkModuleDeps, IssueVisibility } from './ports.js';
import { issueLinkView } from './views.js';

const SPEC = INTEGRATION_COMMANDS.linkExecutionToIssue;
const LINK_AGGREGATE = 'execution_issue_link';

const LinkAudit = z.object({
  runId: LinkExecutionToIssuePayload.shape.runId,
  jiraIssueId: LinkExecutionToIssuePayload.shape.jiraIssueId,
  linkRole: LinkExecutionToIssuePayload.shape.linkRole,
});

/**
 * `linkExecutionToIssue` (S15 design §4.1, T15-020): the run's origin link to the Jira issue it was
 * started from. The caller must be the user who started the run (`execution.start` on it), and the
 * issue must be one they can browse in Jira (`SOURCE_ACCESS_DENIED` otherwise): the issue ID in
 * the body is a claim, the browse check is the proof. A run the caller cannot read is `NOT_FOUND`.
 * Re-linking returns the existing link (`replayed`).
 */
export function linkExecutionToIssueCommand(
  deps: Omit<IssueLinkModuleDeps, 'issues'> & { readonly issues: IssueVisibility },
) {
  const service = new IssueLinkService(deps.links);
  return defineCommand({
    name: 'linkExecutionToIssue',
    payload: SPEC.payload,
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: 'execution.read',
    auditPayload: LinkAudit,
    auditRefs: (payload) => ({ executionId: payload.runId }),
    allowedPrincipals: ['USER'],

    async resource(tx, payload, ctx) {
      const facts = await deps.runs.authzFacts(tx, ctx, payload.runId);
      return facts === null ? null : { ref: { kind: 'EXECUTION', id: payload.runId }, facts };
    },

    async handler(ctx, payload): Promise<HandlerResult<LinkExecutionToIssueResult>> {
      const { tx, trusted } = ctx;
      const facts = await deps.runs.authzFacts(tx, trusted, payload.runId);
      if (facts?.kind !== 'EXECUTION') {
        throw new DomainRejection('NOT_FOUND', { reason: 'RUN_NOT_FOUND' });
      }
      if (
        trusted.principal.type !== 'USER' ||
        facts.execution.initiatorAccountId !== trusted.principal.accountId
      ) {
        throw new DomainRejection('FORBIDDEN', { reason: 'NOT_RUN_INITIATOR' });
      }
      const issue = (await deps.issues.visibleIssues(trusted, [payload.jiraIssueId])).get(
        payload.jiraIssueId,
      );
      if (issue === undefined) {
        throw new DomainRejection('SOURCE_ACCESS_DENIED', { reason: 'ISSUE_NOT_BROWSABLE' });
      }
      const { link, replayed } = await service.recordIssueLink(tx, trusted, ctx.ids, {
        runId: payload.runId,
        jiraIssueId: payload.jiraIssueId,
      });
      if (!replayed) {
        ctx.transition({
          aggregate: { type: LINK_AGGREGATE, id: link.id },
          before: null,
          after: { state: link.linkState, revision: link.revision },
          action: 'integration.issueLinked',
          refs: { executionId: payload.runId },
        });
      }
      return { result: { link: issueLinkView(link, issue), replayed }, revisions: {} };
    },
  });
}
