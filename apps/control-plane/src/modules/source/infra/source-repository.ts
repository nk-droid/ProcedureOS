import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb, tableAggregateLock } from '@procedureos/kernel';
import type { Insertable, Selectable } from 'kysely';
import type {
  SourceClausesTable,
  SourceDatabase,
  SourceSnapshotsTable,
  SourceSyncStateTable,
  SourcesTable,
} from './schema.js';

/**
 * Reads and writes of the source tables (migration 0017). Every query names the tenant even
 * though RLS enforces it (defense in depth, S02-DR-054). Snapshots and clauses are insert-only.
 */
const db = (tx: Tx) => moduleDb<SourceDatabase>(tx);

/** The `source` aggregate: a source row and its revision, locked `FOR UPDATE`. */
export const SOURCE_AGGREGATE = 'source';
export const sourceLock = tableAggregateLock({
  aggregate: SOURCE_AGGREGATE,
  table: 'public.sources',
});

export type SourceRow = Selectable<SourcesTable>;
export type SnapshotRow = Selectable<SourceSnapshotsTable>;
export type ClauseRow = Selectable<SourceClausesTable>;
export type SyncStateRow = Selectable<SourceSyncStateTable>;
export type NewSource = Insertable<SourcesTable>;
export type NewSnapshot = Insertable<SourceSnapshotsTable>;
export type NewClause = Insertable<SourceClausesTable>;

/** Clause rows per INSERT: 2,000 clauses × 21 columns stay well under the 65,535 parameters. */
const CLAUSE_BATCH = 500;

export async function findSourceByExternalId(
  tx: Tx,
  tenantId: TenantId,
  sourceType: SourceRow['source_type'],
  externalId: string,
): Promise<SourceRow | null> {
  const row = await db(tx)
    .selectFrom('sources')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_type', '=', sourceType)
    .where('external_id', '=', externalId)
    .executeTakeFirst();
  return row ?? null;
}

export async function findSource(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
): Promise<SourceRow | null> {
  const row = await db(tx)
    .selectFrom('sources')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', sourceId)
    .executeTakeFirst();
  return row ?? null;
}

/** Inserts the source unless the tenant already tracks it; `true` when this call inserted it. */
export async function insertSourceIfAbsent(tx: Tx, row: NewSource): Promise<boolean> {
  const inserted = await db(tx)
    .insertInto('sources')
    .values(row)
    .onConflict((conflict) =>
      conflict.columns(['tenant_id', 'source_type', 'external_id']).doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return inserted !== undefined;
}

export async function findSnapshotByVersion(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
  sourceVersion: number,
  normalizerVersion: string,
): Promise<SnapshotRow | null> {
  const row = await db(tx)
    .selectFrom('source_snapshots')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', sourceId)
    .where('source_version', '=', sourceVersion)
    .where('normalizer_version', '=', normalizerVersion)
    .executeTakeFirst();
  return row ?? null;
}

export async function findSnapshot(
  tx: Tx,
  tenantId: TenantId,
  snapshotId: string,
): Promise<SnapshotRow | null> {
  const row = await db(tx)
    .selectFrom('source_snapshots')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', snapshotId)
    .executeTakeFirst();
  return row ?? null;
}

/** The newest snapshot of an older version, any normalizer: the import's predecessor. */
export async function latestSnapshotBefore(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
  sourceVersion: number,
): Promise<string | null> {
  const row = await db(tx)
    .selectFrom('source_snapshots')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', sourceId)
    .where('source_version', '<', sourceVersion)
    .orderBy('source_version', 'desc')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}

export async function listSnapshotsOf(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
  limit: number,
): Promise<SnapshotRow[]> {
  return db(tx)
    .selectFrom('source_snapshots')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', sourceId)
    .orderBy('source_version', 'desc')
    .orderBy('id', 'desc')
    .limit(limit)
    .execute();
}

export async function insertSnapshot(tx: Tx, row: NewSnapshot): Promise<void> {
  await db(tx).insertInto('source_snapshots').values(row).execute();
}

export async function insertClauses(tx: Tx, rows: readonly NewClause[]): Promise<void> {
  for (let start = 0; start < rows.length; start += CLAUSE_BATCH) {
    await db(tx)
      .insertInto('source_clauses')
      .values(rows.slice(start, start + CLAUSE_BATCH))
      .execute();
  }
}

export type ClauseFilter = {
  readonly anchors?: readonly string[] | undefined;
  readonly lineageKeys?: readonly string[] | undefined;
  /** Keyset: clauses after this `seq`. */
  readonly afterSeq?: number | undefined;
  readonly limit: number;
};

export async function listClauses(
  tx: Tx,
  tenantId: TenantId,
  snapshotId: string,
  filter: ClauseFilter,
): Promise<ClauseRow[]> {
  let query = db(tx)
    .selectFrom('source_clauses')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('snapshot_id', '=', snapshotId);
  if (filter.anchors !== undefined) query = query.where('anchor', 'in', [...filter.anchors]);
  if (filter.lineageKeys !== undefined) {
    query = query.where('lineage_key', 'in', [...filter.lineageKeys]);
  }
  if (filter.afterSeq !== undefined) query = query.where('seq', '>', filter.afterSeq);
  return query.orderBy('seq').limit(filter.limit).execute();
}

export async function findClause(
  tx: Tx,
  tenantId: TenantId,
  clauseId: string,
): Promise<ClauseRow | null> {
  const row = await db(tx)
    .selectFrom('source_clauses')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', clauseId)
    .executeTakeFirst();
  return row ?? null;
}

export async function findClauses(
  tx: Tx,
  tenantId: TenantId,
  clauseIds: readonly string[],
): Promise<ClauseRow[]> {
  if (clauseIds.length === 0) return [];
  return db(tx)
    .selectFrom('source_clauses')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', [...clauseIds])
    .orderBy('id')
    .execute();
}

export type SourceImportUpdate = {
  readonly id: string;
  readonly revision: number;
  readonly now: Instant;
  readonly title: string;
  readonly url: string | null;
  readonly spaceId: string;
  /** Set when the imported version is the newest one imported. */
  readonly current?: { readonly snapshotId: string; readonly version: number };
  readonly clauseIdPattern?: string;
};

/** Records an import on a locked source; the caller holds the lock and passes the new revision. */
export async function updateSourceAfterImport(
  tx: Tx,
  tenantId: TenantId,
  update: SourceImportUpdate,
): Promise<void> {
  await db(tx)
    .updateTable('sources')
    .set({
      title: update.title,
      url: update.url,
      confluence_space_id: update.spaceId,
      ...(update.current === undefined
        ? {}
        : {
            current_snapshot_id: update.current.snapshotId,
            latest_imported_version: update.current.version,
          }),
      ...(update.clauseIdPattern === undefined
        ? {}
        : { clause_id_pattern: update.clauseIdPattern }),
      updated_at: update.now,
      revision: update.revision,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', update.id)
    .execute();
}

export async function findSyncState(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
): Promise<SyncStateRow | null> {
  const row = await db(tx)
    .selectFrom('source_sync_state')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', sourceId)
    .executeTakeFirst();
  return row ?? null;
}

export async function findSyncStates(
  tx: Tx,
  tenantId: TenantId,
  sourceIds: readonly string[],
): Promise<SyncStateRow[]> {
  if (sourceIds.length === 0) return [];
  return db(tx)
    .selectFrom('source_sync_state')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_id', 'in', [...sourceIds])
    .execute();
}

export async function insertSyncState(
  tx: Tx,
  row: Insertable<SourceSyncStateTable>,
): Promise<void> {
  await db(tx).insertInto('source_sync_state').values(row).execute();
}

export type KnownVersionAdvance = {
  readonly sourceId: string;
  readonly version: number;
  readonly editedAt: Instant;
  readonly now: Instant;
  /** How the version was seen; an import by default. */
  readonly via?: 'IMPORT' | 'MANUAL_REFRESH';
};

/**
 * Raises `latest_known_version` only if the new version is higher (S04-DR-074): of concurrent
 * detections only the one whose update matched emits. Returns the prior version when it won.
 */
export async function advanceKnownVersion(
  tx: Tx,
  tenantId: TenantId,
  advance: KnownVersionAdvance,
): Promise<{ readonly priorVersion: number } | null> {
  const prior = await db(tx)
    .selectFrom('source_sync_state')
    .select(['latest_known_version', 'revision'])
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', advance.sourceId)
    .forUpdate()
    .executeTakeFirst();
  if (prior === undefined || prior.latest_known_version >= advance.version) return null;
  await db(tx)
    .updateTable('source_sync_state')
    .set({
      latest_known_version: advance.version,
      latest_known_edited_at: advance.editedAt,
      latest_known_detected_at: advance.now,
      latest_known_observed_via: advance.via ?? 'IMPORT',
      last_check_at: advance.now,
      last_check_via: advance.via ?? 'IMPORT',
      last_successful_check_at: advance.now,
      updated_at: advance.now,
      revision: Number(prior.revision) + 1,
    })
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', advance.sourceId)
    .where('latest_known_version', '<', advance.version)
    .execute();
  return { priorVersion: prior.latest_known_version };
}

/** Records a successful check that found nothing newer (S04 design §5.5). */
export async function recordCheck(
  tx: Tx,
  tenantId: TenantId,
  check: {
    readonly sourceId: string;
    readonly via: 'MANUAL_REFRESH';
    readonly now: Instant;
    readonly nextCheckAt: Instant;
  },
): Promise<void> {
  const prior = await db(tx)
    .selectFrom('source_sync_state')
    .select('revision')
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', check.sourceId)
    .forUpdate()
    .executeTakeFirst();
  if (prior === undefined) return;
  await db(tx)
    .updateTable('source_sync_state')
    .set({
      last_check_at: check.now,
      last_check_via: check.via,
      last_successful_check_at: check.now,
      next_check_at: check.nextCheckAt,
      updated_at: check.now,
      revision: Number(prior.revision) + 1,
    })
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', check.sourceId)
    .execute();
}

export type SourceListFilter = {
  readonly status?: SourceRow['status'] | undefined;
  readonly namespace?: string | undefined;
  readonly syncStatus?: SyncStateRow['status'] | undefined;
  readonly q?: string | undefined;
  /** Keyset: sources whose id sorts after this one. */
  readonly afterId?: string | undefined;
  readonly limit: number;
};

/** Sources by id (ULIDs sort by creation), filtered; `q` matches the title, case-insensitive. */
export async function listSources(
  tx: Tx,
  tenantId: TenantId,
  filter: SourceListFilter,
): Promise<SourceRow[]> {
  let query = db(tx).selectFrom('sources').selectAll('sources').where('tenant_id', '=', tenantId);
  if (filter.status !== undefined) query = query.where('status', '=', filter.status);
  if (filter.namespace !== undefined) query = query.where('namespace', '=', filter.namespace);
  if (filter.q !== undefined) {
    const pattern = `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    query = query.where('title', 'ilike', pattern);
  }
  if (filter.syncStatus !== undefined) {
    const syncStatus = filter.syncStatus;
    query = query.where((eb) =>
      eb.exists(
        eb
          .selectFrom('source_sync_state')
          .select('source_sync_state.source_id')
          .whereRef('source_sync_state.source_id', '=', 'sources.id')
          .where('source_sync_state.tenant_id', '=', tenantId)
          .where('source_sync_state.status', '=', syncStatus),
      ),
    );
  }
  if (filter.afterId !== undefined) query = query.where('id', '>', filter.afterId);
  return query.orderBy('id').limit(filter.limit).execute();
}
