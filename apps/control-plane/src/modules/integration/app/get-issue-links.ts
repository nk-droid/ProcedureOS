import { INTEGRATION_QUERIES } from '@procedureos/contracts';
import type { Instant, IssueLinkView } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import type { IssueLinkModuleDeps } from './ports.js';
import { issueLinkView } from './views.js';

const SPEC = INTEGRATION_QUERIES.getIssueLinks;

const REGISTER = 'register';
/**
 * The register is a gate, not a read: the viewer is listed as its owner and participant so that
 * owner- and participant-scoped `execution.read` grants (a run's participant or approver, S03
 * permission catalog) pass it, and the per-run check below decides what they see. A viewer
 * without any `execution.read` grant is still denied.
 */
const RUN_REGISTER = (loadedAt: Instant, viewer: readonly string[]): ResolvedResource => ({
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
      ownerAccountIds: viewer,
      participantAccountIds: viewer,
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
    // Any `execution.read` grant passes the gate (S15 design §7.4: `execution.read` per run, as a
    // filter); the per-run check below decides what the viewer sees.
    resource: (_tx, _params, ctx) =>
      Promise.resolve(
        RUN_REGISTER(
          ctx.receivedAt,
          ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER'
            ? [ctx.principal.accountId]
            : [],
        ),
      ),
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
          { tx, controlled: false },
        );
        if (decision.allowed) readable.push(link);
      }
      const issue =
        readable.length === 0
          ? undefined
          : (await deps.issues?.visibleIssues(trusted, [jiraIssueId]))?.get(jiraIssueId);
      const links: IssueLinkView[] = readable.map((link) => issueLinkView(link, issue));
      return { links };
    },
  });
}
