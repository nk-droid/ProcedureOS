import { z } from 'zod';
import { zInstant } from '../validation/index.js';
import { zSrcId } from './ids.js';
import { MAX_EXPECTED_EVENT_DELAY_SECONDS, SOURCE_CHECK_INTERVAL_SECONDS } from './limits.js';
import { zConfluencePageId } from './source.js';

/**
 * Drift detection and sync state (IF-12; S04 design §3.5, §4.2, §4.4, §5.1, §5.5). Detection is
 * eventual: product events are hints to check, never an authority, and reconciliation and manual
 * refresh cover lost events.
 */

export const SOURCE_SYNC_STATUSES = [
  'HEALTHY',
  'CHECK_PENDING',
  'RETRYING',
  'FAILED',
  'ACCESS_LOST',
  'SOURCE_REMOVED',
  'DISABLED',
] as const;
export const SourceSyncStatus = z.enum(SOURCE_SYNC_STATUSES);
export type SourceSyncStatus = z.infer<typeof SourceSyncStatus>;

export const SOURCE_SYNC_FAILURE_REASONS = [
  'SOURCE_UNAVAILABLE',
  'RATE_LIMITED_PERSISTENT',
  'APP_ACCESS_LOST',
  'SOURCE_TRASHED',
  'SOURCE_DELETED',
  'INVALID_RESPONSE',
  'DEPENDENCY_UNAVAILABLE',
] as const;
export const SourceSyncFailureReason = z.enum(SOURCE_SYNC_FAILURE_REASONS);
export type SourceSyncFailureReason = z.infer<typeof SourceSyncFailureReason>;

/** How a version observation or check happened. */
export const SOURCE_CHECK_VIAS = [
  'PRODUCT_EVENT',
  'RECONCILIATION',
  'MANUAL_REFRESH',
  'IMPORT',
] as const;
export const SourceCheckVia = z.enum(SOURCE_CHECK_VIAS);
export type SourceCheckVia = z.infer<typeof SourceCheckVia>;

export const SOURCE_FRESHNESS = ['CURRENT', 'OVERDUE', 'NEVER_CHECKED'] as const;
export const SourceFreshness = z.enum(SOURCE_FRESHNESS);
export type SourceFreshness = z.infer<typeof SourceFreshness>;

const version = z.number().int().min(1).max(2_147_483_647);

export const SourceSyncView = z.strictObject({
  sourceId: zSrcId,
  status: SourceSyncStatus,
  freshness: SourceFreshness,
  latestKnownVersion: version,
  latestKnownEditedAt: zInstant.optional(),
  latestKnownDetectedAt: zInstant.optional(),
  lastImportedVersion: version.nullable(),
  lastCheckAt: zInstant.optional(),
  lastSuccessfulCheckAt: zInstant.optional(),
  lastCheckVia: SourceCheckVia.optional(),
  lastFailure: z.strictObject({ reason: SourceSyncFailureReason, at: zInstant }).optional(),
  nextCheckAt: zInstant,
  checkIntervalSeconds: z
    .number()
    .int()
    .min(SOURCE_CHECK_INTERVAL_SECONDS.min)
    .max(SOURCE_CHECK_INTERVAL_SECONDS.max),
  detectionModel: z.literal('EVENTUAL'),
  maxExpectedEventDelaySeconds: z.literal(MAX_EXPECTED_EVENT_DELAY_SECONDS),
});
export type SourceSyncView = z.infer<typeof SourceSyncView>;

export const CONFLUENCE_CONTENT_EVENT_KINDS = [
  'PAGE_CREATED',
  'PAGE_UPDATED',
  'PAGE_TRASHED',
  'PAGE_RESTORED',
  'PAGE_DELETED',
  'PAGE_MOVED',
] as const;
export const ConfluenceContentEventKind = z.enum(CONFLUENCE_CONTENT_EVENT_KINDS);
export type ConfluenceContentEventKind = z.infer<typeof ConfluenceContentEventKind>;

/**
 * A forwarded Confluence content event (P-04-05). The mapping from Forge event names to `kind`,
 * and whether the payload carries a version, are unverified [VERIFY: SPK-03]. Unknown additive
 * fields are dropped, not rejected.
 */
export const ConfluenceContentEventV1 = z.object({
  kind: ConfluenceContentEventKind,
  pageId: zConfluencePageId,
  spaceId: z.string().min(1).max(64).optional(),
  version: version.optional(),
  eventTime: zInstant.optional(),
  deliveryId: z.string().min(1).max(128).optional(),
});
export type ConfluenceContentEventV1 = z.infer<typeof ConfluenceContentEventV1>;

export const CONFLUENCE_CONTENT_EVENT_DISPOSITIONS = ['SCHEDULED', 'UNTRACKED', 'INVALID'] as const;
