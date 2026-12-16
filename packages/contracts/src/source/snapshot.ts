import { z } from 'zod';
import { SHA256_PATTERN } from '../hash.js';
import { zSourceBlockId } from './block-model.js';
import { zSnpId, zSrcId } from './ids.js';

/**
 * Snapshot shapes (S04 design §3.2, §3.7). Snapshots are immutable; warnings name a code, a block
 * and at most a macro name or clause ID, never source text.
 */

export const SNAPSHOT_STORAGE_MODES = ['FULL_SNAPSHOT', 'REFERENCE_ONLY'] as const;
export const SnapshotStorageMode = z.enum(SNAPSHOT_STORAGE_MODES);
export type SnapshotStorageMode = z.infer<typeof SnapshotStorageMode>;

export const SNAPSHOT_WARNING_CODES = [
  'SOURCE_CONTENT_UNSUPPORTED',
  'TRANSCLUSION_NOT_EXPANDED',
  'CLAUSE_ID_DUPLICATE',
  'SOURCE_ARCHIVED',
  'CLAUSE_SPLIT',
  'IMAGE_ALT_TEXT_ONLY',
] as const;
export const SnapshotWarningCode = z.enum(SNAPSHOT_WARNING_CODES);
export type SnapshotWarningCode = z.infer<typeof SnapshotWarningCode>;

export const SnapshotWarning = z.strictObject({
  code: SnapshotWarningCode,
  blockId: zSourceBlockId.optional(),
  /** A macro name, node type or clause ID only. */
  detail: z.string().max(128).optional(),
});
export type SnapshotWarning = z.infer<typeof SnapshotWarning>;

/** Snapshot warnings are capped; the count of omitted warnings is not material to consumers. */
export const SNAPSHOT_WARNINGS_MAX = 500;

export const zSha256 = z.string().max(71).regex(SHA256_PATTERN);

/** What other modules may hold of a snapshot (S04 design §4.4 `getSnapshotRef`). */
export const SnapshotRef = z.strictObject({
  snapshotId: zSnpId,
  sourceId: zSrcId,
  sourceVersion: z.number().int().min(1).max(2_147_483_647),
  contentHash: zSha256,
  /** Canonical web URL of the source, without tokens (CONFIDENTIAL). */
  url: z.string().max(2048).optional(),
});
export type SnapshotRef = z.infer<typeof SnapshotRef>;
