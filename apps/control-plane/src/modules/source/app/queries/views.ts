import { ClauseSpan, SnapshotWarning, formatInstant, zSha256 } from '@procedureos/contracts';
import type {
  ClauseRef,
  ClauseView,
  ClsId,
  Instant,
  RestrictedItem,
  SnpId,
  SourceBlock,
  SourceSnapshotSummary,
  SourceSnapshotView,
  SourceSummary,
  SourceSyncView,
  SrcId,
} from '@procedureos/contracts';
import { z } from 'zod';
import type {
  ClauseRow,
  SnapshotRow,
  SourceRow,
  SyncStateRow,
} from '../../infra/source-repository.js';

/** Row → view mappings of the source read queries (S04 design §4.2). */

const instant = (value: Date): Instant => formatInstant(value);
const Spans = z.array(ClauseSpan).min(1);
const Warnings = z.array(SnapshotWarning).max(500);

export const restricted = (id: string): RestrictedItem => ({ id, restricted: true });

export function sourceSummary(row: SourceRow, sync: SyncStateRow | null): SourceSummary {
  return {
    sourceId: row.id as SrcId,
    sourceType: row.source_type,
    externalId: row.external_id,
    status: row.status,
    title: row.title,
    url: row.url,
    currentSnapshotId: row.current_snapshot_id as SnpId | null,
    latestImportedVersion: row.latest_imported_version,
    syncStatus: sync?.status ?? null,
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    updatedAt: instant(row.updated_at),
    revision: Number(row.revision),
  };
}

/**
 * The sync view: `NEVER_CHECKED` before a successful check, `OVERDUE` once a whole interval has
 * passed after the check was due, else `CURRENT`. Detection is eventual (S04 design §5.5).
 */
export function syncView(row: SyncStateRow, source: SourceRow, now: Instant): SourceSyncView {
  const overdueAt = row.next_check_at.getTime() + row.check_interval_seconds * 1000;
  const failure =
    row.last_failure_reason === null || row.last_failure_at === null
      ? undefined
      : { reason: row.last_failure_reason, at: instant(row.last_failure_at) };
  return {
    sourceId: row.source_id as SrcId,
    status: row.status,
    freshness:
      row.last_successful_check_at === null
        ? 'NEVER_CHECKED'
        : Date.parse(now) > overdueAt
          ? 'OVERDUE'
          : 'CURRENT',
    latestKnownVersion: row.latest_known_version,
    lastImportedVersion: source.latest_imported_version,
    nextCheckAt: instant(row.next_check_at),
    checkIntervalSeconds: row.check_interval_seconds,
    detectionModel: 'EVENTUAL',
    maxExpectedEventDelaySeconds: 180,
    ...(row.latest_known_edited_at === null
      ? {}
      : { latestKnownEditedAt: instant(row.latest_known_edited_at) }),
    ...(row.latest_known_detected_at === null
      ? {}
      : { latestKnownDetectedAt: instant(row.latest_known_detected_at) }),
    ...(row.last_check_at === null ? {} : { lastCheckAt: instant(row.last_check_at) }),
    ...(row.last_successful_check_at === null
      ? {}
      : { lastSuccessfulCheckAt: instant(row.last_successful_check_at) }),
    ...(row.last_check_via === null ? {} : { lastCheckVia: row.last_check_via }),
    ...(failure === undefined ? {} : { lastFailure: failure }),
  };
}

export function snapshotSummary(row: SnapshotRow): SourceSnapshotSummary {
  return {
    snapshotId: row.id as SnpId,
    sourceVersion: row.source_version,
    contentHash: zSha256.parse(row.content_hash),
    clauseCount: row.clause_count,
    retrievedAt: instant(row.retrieved_at),
    normalizerVersion: row.normalizer_version,
    segmenterVersion: row.segmenter_version,
  };
}

export function snapshotView(
  row: SnapshotRow,
  blocks: readonly SourceBlock[] | undefined,
): SourceSnapshotView {
  const warnings = Warnings.safeParse(row.warnings);
  return {
    snapshotId: row.id as SnpId,
    sourceId: row.source_id as SrcId,
    sourceVersion: row.source_version,
    title: row.title,
    url: row.url,
    editedAt: row.edited_at === null ? null : instant(row.edited_at),
    retrievedAt: instant(row.retrieved_at),
    bodyFormat: row.body_format,
    storageMode: row.storage_mode,
    rawHash: zSha256.parse(row.raw_hash),
    contentHash: zSha256.parse(row.content_hash),
    normalizerVersion: row.normalizer_version,
    segmenterVersion: row.segmenter_version,
    matcherVersion: row.matcher_version,
    predecessorSnapshotId: row.predecessor_snapshot_id as SnpId | null,
    sizeBytes: row.size_bytes,
    blockCount: row.block_count,
    clauseCount: row.clause_count,
    warnings: warnings.success ? warnings.data : [],
    origin: 'SOURCE_VERBATIM',
    ...(blocks === undefined ? {} : { blocks: [...blocks] }),
  };
}

/** Everything about a clause but its text and heading path (S04 design §4.4). */
export function clauseRef(row: ClauseRow): ClauseRef {
  return {
    clauseId: row.id as ClsId,
    snapshotId: row.snapshot_id as SnpId,
    sourceId: row.source_id as SrcId,
    seq: row.seq,
    anchor: row.anchor,
    lineageKey: row.lineage_key,
    explicitClauseId: row.explicit_clause_id,
    ordinal: row.ordinal,
    structureKind: row.structure_kind,
    blockIds: row.block_ids,
    spans: Spans.parse(row.spans),
    textLength: row.text_length,
    contentHash: zSha256.parse(row.content_hash),
    looseHash: zSha256.parse(row.loose_hash),
    operativeHint: row.operative_hint,
    predecessorClauseId: row.predecessor_clause_id as ClsId | null,
    matchKind: row.match_kind,
    matchSimilarity: row.match_similarity === null ? null : Number(row.match_similarity),
    textChange: row.text_change,
  };
}

/** A clause with its verbatim text; for viewers who can read the page. */
export function clauseView(row: ClauseRow): ClauseView {
  return {
    ...clauseRef(row),
    origin: 'SOURCE_VERBATIM',
    headingPath: row.heading_path,
    text: row.text ?? '',
  };
}
