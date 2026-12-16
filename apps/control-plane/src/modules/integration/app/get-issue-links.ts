import { INTEGRATION_QUERIES } from '@procedureos/contracts';
import type { Instant, IssueLinkView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import type { IssueLinkModuleDeps } from './ports.js';
import { issueLinkView } from './views.js';

const SPEC = INTEGRATION_QUERIES.getIssueLinks;

const REGISTER = 'register';
const RUN_REGISTER = (loadedAt: Instant): ResolvedResource => ({
  ref: { kind: 'EXECUTION', id: REGISTER },
  facts: {
    kind: 'EXECUTION',
    loadedAt,
    loadedBy: 'integration',
    execution: {
      runId: REGISTER,
      procedureId: REGISTER,
      versionId: REGISTER,
      requesterAccountId: '',
      initiatorAccountId: '',
      ownerAccountIds: [],
      participantAccountIds: [],
      procedureOwnerAccountIds: [],
      policies: {},
    },
  },
});

/**
 * `getIssueLinks` (S15 design §7.4): the runs linked to a Jira issue that this viewer may read.
 * Runs the viewer cannot read are dropped without a count (INV-11), then the issue is checked
 * against what the viewer can browse in Jira. The issue ID is only a lookup key; the filters, not
 * the ID, decide what is returned.
 */
export function getIssueLinksQuery(deps: IssueLinkModuleDeps) {
  return defineQuery({
    name: 'getIssueLinks',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    // The tenant's run register, as S10's `listExecutions` reads it: `ANY` grants pass here, and
    // the per-run `execution.read` check below decides what the viewer sees.
    resource: (_tx, _params, ctx) => Promise.resolve(RUN_REGISTER(ctx.receivedAt)),
    async handler({ trusted, tx }, { jiraIssueId }) {
      const candidates = await deps.links.liveLinksByIssue(tx, trusted.tenantId, jiraIssueId);
      const readable = [];
      for (const link of candidates) {
        const facts = await deps.runs.authzFacts(tx, trusted, link.runId);
        if (facts === null) continue;
        const decision = await deps.authz.authorize(
          trusted,
          'execution.read',
          { kind: 'EXECUTION', id: link.runId },
          facts,
        );
        if (decision.allowed) readable.push(link);
      }
      const issueVisible =
        readable.length > 0 &&
        deps.issues !== undefined &&
        (await deps.issues.visibleIssueIds(trusted, [jiraIssueId])).has(jiraIssueId);
      const links: IssueLinkView[] = readable.map((link) => issueLinkView(link, issueVisible));
      return { links };
    },
  });
}
