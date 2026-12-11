import type {
  AggregateLock,
  Clock,
  DataOrigin,
  Instant,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, TenantRepository, moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type {
  ExecutionIssueLinksTable,
  IntegrationTables,
  IssueLinkRole,
  IssueLinkState,
  IssueStatusCategory,
} from './schema.js';
import {
  bigintNumber,
  compact,
  instant,
  nullableInstant,
  nullablePrefixed,
  optionalDate,
  prefixed,
} from './stored.js';

type LinkRow = Selectable<ExecutionIssueLinksTable>;

const COLUMNS = [
  'id',
  'run_id',
  'step_id',
  'obligation_key',
  'link_role',
  'jira_issue_id',
  'jira_issue_key_cached',
  'jira_project_id',
  'jira_project_key_cached',
  'link_state',
  'last_known_status_name',
  'last_known_status_category',
  'source_updated_at',
  'last_synced_at',
  'consecutive_access_failures',
  'created_by_job_id',
  'backlink_job_id',
  'remote_link_global_id',
  'created_by',
  'unlinked_at',
  'unlinked_by',
  'data_origin',
  'namespace',
  'created_at',
  'updated_at',
  'revision',
] as const satisfies readonly (keyof LinkRow)[];

export type ExecutionIssueLink = {
  readonly id: PrefixedId<'ilk'>;
  readonly tenantId: TenantId;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'> | null;
  readonly obligationKey: string | null;
  readonly linkRole: IssueLinkRole;
  readonly jiraIssueId: string;
  readonly jiraIssueKeyCached: string | null;
  readonly jiraProjectId: string | null;
  readonly jiraProjectKeyCached: string | null;
  readonly linkState: IssueLinkState;
  readonly lastKnownStatusName: string | null;
  readonly lastKnownStatusCategory: IssueStatusCategory | null;
  readonly sourceUpdatedAt: Instant | null;
  readonly lastSyncedAt: Instant | null;
  readonly consecutiveAccessFailures: number;
  readonly createdByJobId: PrefixedId<'ijb'> | null;
  readonly backlinkJobId: PrefixedId<'ijb'> | null;
  readonly remoteLinkGlobalId: string | null;
  readonly createdBy: string;
  readonly unlinkedAt: Instant | null;
  readonly unlinkedBy: string | null;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
  readonly revision: number;
};

export type NewExecutionIssueLink = {
  readonly id: PrefixedId<'ilk'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId?: PrefixedId<'stp'> | null;
  readonly obligationKey?: string | null;
  readonly linkRole: IssueLinkRole;
  /** Numeric Jira issue ID, the link's identity. */
  readonly jiraIssueId: string;
  readonly jiraIssueKeyCached?: string | null;
  readonly jiraProjectId?: string | null;
  readonly jiraProjectKeyCached?: string | null;
  readonly createdByJobId?: PrefixedId<'ijb'> | null;
  /** `procedureos:<tenantId>:<runId>` once a backlink is requested. */
  readonly remoteLinkGlobalId?: string | null;
  /** Principal reference, e.g. `user:<accountId>` or `job:<jobKey>`. */
  readonly createdBy: string;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string | null;
};

/** Snapshot, state and backlink columns; the run, issue and role never change. */
export type ExecutionIssueLinkPatch = {
  readonly jiraIssueKeyCached?: string | null;
  readonly jiraProjectId?: string | null;
  readonly jiraProjectKeyCached?: string | null;
  readonly linkState?: IssueLinkState;
  readonly lastKnownStatusName?: string | null;
  readonly lastKnownStatusCategory?: IssueStatusCategory | null;
  readonly sourceUpdatedAt?: Instant | null;
  readonly lastSyncedAt?: Instant | null;
  readonly consecutiveAccessFailures?: number;
  readonly backlinkJobId?: PrefixedId<'ijb'> | null;
  readonly remoteLinkGlobalId?: string | null;
  readonly unlinkedAt?: Instant | null;
  readonly unlinkedBy?: string | null;
};

export type LinkedIssue = {
  readonly link: ExecutionIssueLink;
  /** True when a live link for the same run, issue and role already existed. */
  readonly replayed: boolean;
};

const db = (tx: Tx) => moduleDb<IntegrationTables>(tx);

function toLink(row: LinkRow): ExecutionIssueLink {
  return {
    id: prefixed('ilk', row.id),
    tenantId: prefixed('tnt', row.tenant_id),
    runId: prefixed('run', row.run_id),
    stepId: nullablePrefixed('stp', row.step_id),
    obligationKey: row.obligation_key,
    linkRole: row.link_role,
    jiraIssueId: row.jira_issue_id,
    jiraIssueKeyCached: row.jira_issue_key_cached,
    jiraProjectId: row.jira_project_id,
    jiraProjectKeyCached: row.jira_project_key_cached,
    linkState: row.link_state,
    lastKnownStatusName: row.last_known_status_name,
    lastKnownStatusCategory: row.last_known_status_category,
    sourceUpdatedAt: nullableInstant(row.source_updated_at),
    lastSyncedAt: nullableInstant(row.last_synced_at),
    consecutiveAccessFailures: row.consecutive_access_failures,
    createdByJobId: nullablePrefixed('ijb', row.created_by_job_id),
    backlinkJobId: nullablePrefixed('ijb', row.backlink_job_id),
    remoteLinkGlobalId: row.remote_link_global_id,
    createdBy: row.created_by,
    unlinkedAt: nullableInstant(row.unlinked_at),
    unlinkedBy: row.unlinked_by,
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    createdAt: instant(row.created_at),
    updatedAt: instant(row.updated_at),
    revision: bigintNumber(row.revision),
  };
}

/**
 * `execution_issue_links` (migration 0011, S15 design §3.3, §7). Reads and OCC updates go through
 * the kernel's {@link TenantRepository}; `tenantId` arguments must be the transaction's tenant, and
 * RLS hides or refuses anything else. "Live" links are those not `UNLINKED`.
 */
export class ExecutionIssueLinkRepository {
  readonly #base: TenantRepository<LinkRow>;
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#base = new TenantRepository<LinkRow>(
      {
        aggregate: 'execution_issue_link',
        table: 'public.execution_issue_links',
        columns: COLUMNS,
      },
      clock,
    );
  }

  get aggregateLock(): AggregateLock {
    return this.#base.aggregateLock;
  }

  async findById(tx: Tx, id: string): Promise<ExecutionIssueLink | null> {
    const row = await this.#base.findById(tx, id);
    return row === null ? null : toLink(row);
  }

  /** `SELECT … FOR UPDATE`; required before {@link update}. */
  async lock(tx: Tx, id: string): Promise<ExecutionIssueLink | null> {
    const row = await this.#base.lockById(tx, id);
    return row === null ? null : toLink(row);
  }

  /** The live link for a run, issue and role, if any. */
  async findLive(
    tx: Tx,
    tenantId: TenantId,
    key: { readonly runId: string; readonly jiraIssueId: string; readonly linkRole: IssueLinkRole },
  ): Promise<ExecutionIssueLink | null> {
    const row = await db(tx)
      .selectFrom('execution_issue_links')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', key.runId)
      .where('jira_issue_id', '=', key.jiraIssueId)
      .where('link_role', '=', key.linkRole)
      .where('link_state', '<>', 'UNLINKED')
      .executeTakeFirst();
    return row === undefined ? null : toLink(row);
  }

  /**
   * Links a run to an issue in a role, or returns the live link that already does (S15 design
   * §7.3: unique per role). A concurrent duplicate waits on the partial unique index
   * `execution_issue_links_active_key` and then replays the committed link instead of failing with
   * a unique violation, so the transaction stays usable.
   */
  async linkIssue(tx: Tx, tenantId: TenantId, input: NewExecutionIssueLink): Promise<LinkedIssue> {
    const now = this.#clock.now();
    // No conflict target: the arbiter is a partial index, whose inference would depend on how the
    // predicate is bound. Any other unique key is the primary key, which a fresh ID never hits.
    const inserted = await db(tx)
      .insertInto('execution_issue_links')
      .values({
        id: input.id,
        tenant_id: tenantId,
        run_id: input.runId,
        step_id: input.stepId,
        obligation_key: input.obligationKey,
        link_role: input.linkRole,
        jira_issue_id: input.jiraIssueId,
        jira_issue_key_cached: input.jiraIssueKeyCached,
        jira_project_id: input.jiraProjectId,
        jira_project_key_cached: input.jiraProjectKeyCached,
        created_by_job_id: input.createdByJobId,
        remote_link_global_id: input.remoteLinkGlobalId,
        created_by: input.createdBy,
        data_origin: input.dataOrigin,
        namespace: input.namespace,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) => oc.doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted !== undefined) return { link: toLink(inserted), replayed: false };

    const existing = await this.findLive(tx, tenantId, input);
    if (existing === null) {
      throw new KernelInvariantError(
        'integration.link_conflict_unresolved',
        `link ${input.id} conflicted but no live link exists for its run, issue and role`,
      );
    }
    return { link: existing, replayed: true };
  }

  /** Live links of a Jira issue (S15 design §7.2), oldest first. */
  async liveLinksByIssue(
    tx: Tx,
    tenantId: TenantId,
    jiraIssueId: string,
  ): Promise<ExecutionIssueLink[]> {
    const rows = await db(tx)
      .selectFrom('execution_issue_links')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('jira_issue_id', '=', jiraIssueId)
      .where('link_state', '<>', 'UNLINKED')
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toLink);
  }

  /** Live links of a run, oldest first. */
  async liveLinksByRun(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionIssueLink[]> {
    const rows = await db(tx)
      .selectFrom('execution_issue_links')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId)
      .where('link_state', '<>', 'UNLINKED')
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(toLink);
  }

  /** OCC update of a row locked by {@link lock} in this transaction. */
  async update(
    tx: Tx,
    id: string,
    expectedRevision: number,
    patch: ExecutionIssueLinkPatch,
  ): Promise<ExecutionIssueLink> {
    const row = await this.#base.updateWithRevision(
      tx,
      id,
      expectedRevision,
      compact<LinkRow>({
        jira_issue_key_cached: patch.jiraIssueKeyCached,
        jira_project_id: patch.jiraProjectId,
        jira_project_key_cached: patch.jiraProjectKeyCached,
        link_state: patch.linkState,
        last_known_status_name: patch.lastKnownStatusName,
        last_known_status_category: patch.lastKnownStatusCategory,
        source_updated_at: optionalDate(patch.sourceUpdatedAt),
        last_synced_at: optionalDate(patch.lastSyncedAt),
        consecutive_access_failures: patch.consecutiveAccessFailures,
        backlink_job_id: patch.backlinkJobId,
        remote_link_global_id: patch.remoteLinkGlobalId,
        unlinked_at: optionalDate(patch.unlinkedAt),
        unlinked_by: patch.unlinkedBy,
      }),
    );
    return toLink(row);
  }
}
