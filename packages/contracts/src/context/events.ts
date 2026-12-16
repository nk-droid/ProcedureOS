import { z } from 'zod';
import { CoverageState, DataOrigin, FactState } from '../enums.js';
import { defineEvent } from '../events.js';
import { zId, zInstant } from '../validation/index.js';
import { CanonicalKind, CheckpointKind } from './enums.js';
import { zCanonicalKey, zCctId, zCssId, zSmpId } from './ids.js';
import { zSha256 } from './scope.js';

/**
 * Context engine events (design §4.5; P-05-05, P-05-06). Payloads carry IDs, enums, hashes and
 * counts only: never titles, field values or JQL bound values (S05-DR-171). Consumers parse
 * leniently, so additive fields pass through.
 */

/** Fact paths `<fact>.<field>`; names only. */
const zFactPath = z.string().max(129);
const changedFields = z.array(zFactPath).max(256);
const zVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/**
 * A snapshot was recorded. Never for `SANDBOX` or `DISCOVERY` snapshots (S05-DR-124, DR-133).
 * `snapshotId`, `runId` and `contractVersion` are the S00 §11 core; the rest is P-05-06.
 */
export const ContextSnapshotRecorded = defineEvent({
  type: 'ContextSnapshotRecorded',
  schemaVersion: 1,
  producer: 'S05',
  data: z.strictObject({
    snapshotId: zCssId,
    runId: zId('run').optional(),
    contractVersion: z.string().max(32),
    contractId: zCctId,
    purpose: z.enum(['CHECKPOINT', 'PREVIEW', 'ON_DEMAND', 'BACKGROUND_REFRESH']),
    checkpoint: CheckpointKind.optional(),
    state: FactState,
    /** Source key → coverage. */
    coverageSummary: z.record(z.string().max(96), CoverageState),
    hash: zSha256,
    live: z.boolean(),
    dataOrigin: DataOrigin,
    previousSnapshotId: zCssId.optional(),
    changedFields,
  }),
});

/** Reasons a run's context became stale (P-05-05). */
export const CONTEXT_STALE_REASONS = [
  'SOURCE_VERSION_CHANGED',
  'BACKGROUND_REFRESH_CHANGED',
  'CHANGED_AFTER_ACTION',
  'FRESHNESS_EXPIRED',
  'OBJECT_CHANGED',
] as const;

/** At most this many object keys travel in a stale event; beyond it only the count does. */
export const STALE_EVENT_MAX_OBJECT_KEYS = 50;

/** A run's context is stale (CTX-010; P-05-05). Deduplicated per `(runId, reason, sourceEventId)`. */
export const ContextStaleDetected = defineEvent({
  type: 'ContextStaleDetected',
  schemaVersion: 1,
  producer: 'S05',
  data: z.strictObject({
    runId: zId('run'),
    contractId: zCctId,
    snapshotId: zCssId,
    reason: z.enum(CONTEXT_STALE_REASONS),
    /** Empty when more than 50 objects changed: then `objectKeyCount` alone tells how many. */
    objectKeys: z.array(zCanonicalKey).max(STALE_EVENT_MAX_OBJECT_KEYS),
    objectKeyCount: z.number().int().min(0).max(1_000_000),
    changedFields,
    detectedAt: zInstant,
    /** The event that revealed the change, e.g. a `SourceVersionDetected` ID. */
    sourceEventId: z.string().min(1).max(64).optional(),
  }),
});

export const SUBJECT_MAPPING_CHANGES = [
  'PROPOSED',
  'REVIEWED',
  'RETIRED',
  'CONFLICT_DETECTED',
  'CONFLICT_RESOLVED',
] as const;

/** A subject mapping version changed (P-05-05); S13 re-evaluates affected scopes. */
export const SubjectMappingChanged = defineEvent({
  type: 'SubjectMappingChanged',
  schemaVersion: 1,
  producer: 'S05',
  data: z.strictObject({
    mappingId: zSmpId,
    lineageId: zSmpId,
    version: zVersion,
    canonicalKind: CanonicalKind,
    change: z.enum(SUBJECT_MAPPING_CHANGES),
  }),
});

export const CONTEXT_EVENTS = [
  ContextSnapshotRecorded,
  ContextStaleDetected,
  SubjectMappingChanged,
] as const;
