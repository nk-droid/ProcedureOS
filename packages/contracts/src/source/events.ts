import { z } from 'zod';
import { ClauseReviewStatus } from '../enums.js';
import { defineEvent } from '../events.js';
import type { EventDefinition } from '../events.js';
import { zId, zInstant } from '../validation/index.js';
import { zComponentVersion } from './block-model.js';
import { zClrId, zClsId, zSnpId, zSrcId } from './ids.js';
import { SOURCE_LIMITS } from './limits.js';
import { zSha256 } from './snapshot.js';
import { SourceType } from './source.js';
import { SourceCheckVia, SourceSyncFailureReason, SourceSyncStatus } from './sync.js';

/**
 * Events produced by S04 (S04 design §4.3, P-04-02, P-04-03). Payloads carry IDs, versions,
 * hashes, enum values, timestamps and counts only: never a title, URL, heading or clause text
 * (S04-DR-130). Consumers parse with `definition.parse`, which accepts additive fields.
 */

const version = z.number().int().min(1).max(2_147_483_647);
const count = z.number().int().min(0).max(2_147_483_647);
/** A Confluence page ID, an upload source key or a connector's external ID. */
const externalId = z.string().min(1).max(256);

export const SourceImported = defineEvent({
  type: 'SourceImported',
  schemaVersion: 1,
  producer: 'S04',
  data: z.strictObject({
    sourceId: zSrcId,
    snapshotId: zSnpId,
    sourceVersion: version,
    sourceType: SourceType,
    contentHash: zSha256,
    clauseCount: z.number().int().min(0).max(SOURCE_LIMITS.clauses),
    normalizerVersion: zComponentVersion,
    segmenterVersion: zComponentVersion,
    predecessorSnapshotId: zSnpId.optional(),
    procedureId: zId('prc').optional(),
  }),
});

/** Exactly one per new version per source (S04-DR-074); times are kept apart (S04-AC-024). */
export const SourceVersionDetected = defineEvent({
  type: 'SourceVersionDetected',
  schemaVersion: 1,
  producer: 'S04',
  data: z.strictObject({
    sourceId: zSrcId,
    sourceType: SourceType,
    externalId,
    priorVersion: version,
    newVersion: version,
    skippedVersions: count,
    lastImportedVersion: version.nullable(),
    editedAt: zInstant,
    detectedAt: zInstant,
    observedVia: SourceCheckVia,
    eventReceivedAt: zInstant.optional(),
    minorEdit: z.boolean().optional(),
  }),
});

export const SourceSyncFailed = defineEvent({
  type: 'SourceSyncFailed',
  schemaVersion: 1,
  producer: 'S04',
  data: z.strictObject({
    sourceId: zSrcId,
    reason: SourceSyncFailureReason,
    status: SourceSyncStatus,
    consecutiveFailures: count,
    lastSuccessfulCheckAt: zInstant.optional(),
  }),
});

export const SourceSyncRecovered = defineEvent({
  type: 'SourceSyncRecovered',
  schemaVersion: 1,
  producer: 'S04',
  data: z.strictObject({
    sourceId: zSrcId,
    previousStatus: SourceSyncStatus,
    lastSuccessfulCheckAt: zInstant,
  }),
});

export const ClauseReviewRecorded = defineEvent({
  type: 'ClauseReviewRecorded',
  schemaVersion: 1,
  producer: 'S04',
  data: z.strictObject({
    reviewId: zClrId,
    clauseId: zClsId,
    procedureId: zId('prc'),
    snapshotId: zSnpId,
    status: ClauseReviewStatus,
    previousStatus: ClauseReviewStatus,
    material: z.boolean(),
    carryForward: z.boolean(),
  }),
});

export const SOURCE_EVENTS = [
  SourceImported,
  SourceVersionDetected,
  SourceSyncFailed,
  SourceSyncRecovered,
  ClauseReviewRecorded,
] as const;

/** A JSON Schema (draft 2020-12, as `z.toJSONSchema` emits it). */
export type JsonSchemaDocument = Readonly<Record<string, unknown>>;

/**
 * JSON Schemas of the event `data` payloads, keyed `type@schemaVersion`, for consumers outside
 * TypeScript. They describe what a producer emits (`io: 'output'`); consumers should still accept
 * additive fields.
 */
export function sourceEventDataJsonSchemas(
  definitions: readonly EventDefinition[] = SOURCE_EVENTS,
): Readonly<Record<string, JsonSchemaDocument>> {
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.key,
      z.toJSONSchema(definition.data, { io: 'output' }) as JsonSchemaDocument,
    ]),
  );
}
