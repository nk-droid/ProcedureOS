import { z } from 'zod';
import { DataOrigin } from '../enums.js';
import { zInstant } from '../validation/index.js';
import { SourceBlock, SourceBodyFormat, zComponentVersion } from './block-model.js';
import {
  ClauseView,
  RestrictedItem,
  ResolvedSpan,
  SourceDiff,
  zClauseAnchor,
  zLineageKey,
} from './clause.js';
import { zSnpId, zSrcId } from './ids.js';
import { SOURCE_LIMITS, SOURCE_PAGE_SIZE } from './limits.js';
import { SnapshotStorageMode, SnapshotWarning, zSha256 } from './snapshot.js';
import { SourceStatus, SourceType } from './source.js';
import { SourceSyncStatus, SourceSyncView } from './sync.js';

/**
 * Source read queries (S04 design §4.2, T04-009). Results that carry page content (titles, heading
 * paths, clause and block text) are returned only to a viewer who can read the page now
 * (S04-DR-131); anyone else gets a {@link RestrictedItem}, and lists leave such sources out, so
 * they reveal neither titles nor counts. Text is `SOURCE_VERBATIM` plain text, never ADF or XHTML.
 */

const version = z.number().int().min(1).max(2_147_483_647);
const zNamespace = z
  .string()
  .max(45)
  .regex(/^demo:[a-z0-9-]{1,40}$/);

export const ListSourcesParams = z.strictObject({
  status: SourceStatus.optional(),
  namespace: zNamespace.optional(),
  syncStatus: SourceSyncStatus.optional(),
  /** Matches titles, case-insensitive; only sources the viewer can read are returned. */
  q: z.string().min(1).max(200).optional(),
});
export type ListSourcesParams = z.infer<typeof ListSourcesParams>;

/** A source as lists show it; `title` and `url` are CONFIDENTIAL. */
export const SourceSummary = z.strictObject({
  sourceId: zSrcId,
  sourceType: SourceType,
  externalId: z.string().min(1).max(256),
  status: SourceStatus,
  title: z.string().max(1000).nullable(),
  url: z.string().max(2048).nullable(),
  currentSnapshotId: zSnpId.nullable(),
  latestImportedVersion: version.nullable(),
  syncStatus: SourceSyncStatus.nullable(),
  dataOrigin: DataOrigin,
  namespace: zNamespace.nullable(),
  updatedAt: zInstant,
  revision: z.number().int().min(1),
});
export type SourceSummary = z.infer<typeof SourceSummary>;

export const SourceSnapshotSummary = z.strictObject({
  snapshotId: zSnpId,
  sourceVersion: version,
  contentHash: zSha256,
  clauseCount: z.number().int().min(0).max(SOURCE_LIMITS.clauses),
  retrievedAt: zInstant,
  normalizerVersion: zComponentVersion,
  segmenterVersion: zComponentVersion,
});
export type SourceSnapshotSummary = z.infer<typeof SourceSnapshotSummary>;

export const GetSourceParams = z.strictObject({ sourceId: zSrcId });
export type GetSourceParams = z.infer<typeof GetSourceParams>;

/** One source with its sync status and its newest snapshots. */
export const SourceView = SourceSummary.extend({
  sync: SourceSyncView.nullable(),
  snapshots: z.array(SourceSnapshotSummary).max(SOURCE_PAGE_SIZE.default),
});
export type SourceView = z.infer<typeof SourceView>;

export const GetSourceResult = z.union([SourceView, RestrictedItem]);
export type GetSourceResult = z.infer<typeof GetSourceResult>;

export const GetSourceSnapshotParams = z.strictObject({
  snapshotId: zSnpId,
  /** Adds the normalized blocks (plain text and typed marks). */
  includeBlocks: z.boolean().optional(),
});
export type GetSourceSnapshotParams = z.infer<typeof GetSourceSnapshotParams>;

export const SourceSnapshotView = z.strictObject({
  snapshotId: zSnpId,
  sourceId: zSrcId,
  sourceVersion: version,
  title: z.string().max(1000).nullable(),
  url: z.string().max(2048).nullable(),
  editedAt: zInstant.nullable(),
  retrievedAt: zInstant,
  bodyFormat: SourceBodyFormat,
  storageMode: SnapshotStorageMode,
  rawHash: zSha256,
  contentHash: zSha256,
  normalizerVersion: zComponentVersion,
  segmenterVersion: zComponentVersion,
  matcherVersion: zComponentVersion,
  predecessorSnapshotId: zSnpId.nullable(),
  sizeBytes: z.number().int().min(0).max(SOURCE_LIMITS.rawBodyBytes),
  blockCount: z.number().int().min(0).max(SOURCE_LIMITS.blocks),
  clauseCount: z.number().int().min(0).max(SOURCE_LIMITS.clauses),
  warnings: z.array(SnapshotWarning).max(500),
  origin: z.literal('SOURCE_VERBATIM'),
  /** With `includeBlocks`, unless the stored body is no longer available. */
  blocks: z.array(SourceBlock).max(SOURCE_LIMITS.blocks).optional(),
});
export type SourceSnapshotView = z.infer<typeof SourceSnapshotView>;

export const GetSourceSnapshotResult = z.union([SourceSnapshotView, RestrictedItem]);
export type GetSourceSnapshotResult = z.infer<typeof GetSourceSnapshotResult>;

export const GetSourceClausesParams = z.strictObject({
  snapshotId: zSnpId,
  anchors: z.array(zClauseAnchor).min(1).max(SOURCE_PAGE_SIZE.max).optional(),
  lineageKeys: z.array(zLineageKey).min(1).max(SOURCE_PAGE_SIZE.max).optional(),
});
export type GetSourceClausesParams = z.infer<typeof GetSourceClausesParams>;

/** An item of `getSourceClauses`: a clause, or one restricted item for the whole snapshot. */
export const SourceClauseItem = z.union([ClauseView, RestrictedItem]);
export type SourceClauseItem = z.infer<typeof SourceClauseItem>;

export const ResolveSpanResult = z.union([ResolvedSpan, RestrictedItem]);
export type ResolveSpanResult = z.infer<typeof ResolveSpanResult>;

/** Two snapshots of one source; the diff is advisory and runs from `fromSnapshotId` to `toSnapshotId`. */
export const DiffSourceSnapshotsParams = z.strictObject({
  fromSnapshotId: zSnpId,
  toSnapshotId: zSnpId,
});
export type DiffSourceSnapshotsParams = z.infer<typeof DiffSourceSnapshotsParams>;

export const DiffSourceSnapshotsResult = z.union([SourceDiff, RestrictedItem]);
export type DiffSourceSnapshotsResult = z.infer<typeof DiffSourceSnapshotsResult>;
