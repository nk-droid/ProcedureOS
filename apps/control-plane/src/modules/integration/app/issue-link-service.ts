import type { IdGenerator, Principal, TenantId, Tx, TrustedContext } from '@procedureos/contracts';
import type { DataOrigin, PrefixedId } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { MAX_ISSUE_LINKS } from '@procedureos/contracts';
import type { ExecutionIssueLinkRepository, LinkedIssue } from '../infra/issue-link-repository.js';

/** The `created_by` reference of a principal (`user:`, `agent:`, `app:` or `job:`). */
export function principalRef(principal: Principal): string {
  switch (principal.type) {
    case 'USER':
      return `user:${principal.accountId}`;
    case 'AGENT_ON_BEHALF_OF_USER':
      return `agent:${principal.agent}:${principal.toolKey}`;
    case 'APP':
      return `app:${principal.reason}`;
    case 'SYSTEM_JOB':
      return `job:${principal.jobKey}`;
  }
}

export type RecordIssueLinkInput = {
  readonly runId: PrefixedId<'run'>;
  /** Numeric Jira issue ID, already proven browsable by the caller. */
  readonly jiraIssueId: string;
  readonly jiraIssueKey?: string;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string | null;
};

/**
 * `IntegrationService.recordIssueLink` (S15 design §4.1, T15-020): records a run's origin link to
 * a Jira issue inside the caller's transaction. Idempotent per run, issue and role (`replayed`),
 * capped at {@link MAX_ISSUE_LINKS} live links per run. The runtime's start flow calls it in the
 * `startExecution` transaction when the run is started from an issue.
 */
export class IssueLinkService {
  readonly #links: ExecutionIssueLinkRepository;

  constructor(links: ExecutionIssueLinkRepository) {
    this.#links = links;
  }

  async recordIssueLink(
    tx: Tx,
    ctx: Pick<TrustedContext, 'tenantId' | 'principal'>,
    ids: IdGenerator,
    input: RecordIssueLinkInput,
  ): Promise<LinkedIssue> {
    const tenantId: TenantId = ctx.tenantId;
    const live = await this.#links.liveLinksByRun(tx, tenantId, input.runId);
    const existing = live.find(
      (link) => link.jiraIssueId === input.jiraIssueId && link.linkRole === 'ORIGIN_REQUEST',
    );
    if (existing !== undefined) return { link: existing, replayed: true };
    if (live.length >= MAX_ISSUE_LINKS) {
      throw new DomainRejection('PRECONDITION_FAILED', { reason: 'ISSUE_LINK_CAP' });
    }
    return this.#links.linkIssue(tx, tenantId, {
      id: ids.next('ilk'),
      runId: input.runId,
      linkRole: 'ORIGIN_REQUEST',
      jiraIssueId: input.jiraIssueId,
      ...(input.jiraIssueKey === undefined ? {} : { jiraIssueKeyCached: input.jiraIssueKey }),
      createdBy: principalRef(ctx.principal),
      ...(input.dataOrigin === undefined ? {} : { dataOrigin: input.dataOrigin }),
      ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
    });
  }
}
