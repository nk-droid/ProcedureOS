import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';
import { ClauseDiffKind } from './clause.js';
import { zSrcId, zSnpId } from './ids.js';
import { CLAUSE_ID_PATTERN_MAX_LENGTH, SOURCE_CHECK_INTERVAL_SECONDS } from './limits.js';
import { SnapshotWarning, zSha256 } from './snapshot.js';

/**
 * Source commands and their results (S04 design §4.1, S04-DR-001–009, S04-DR-076). Identity,
 * tenant and principal always come from the trusted context, never from these payloads.
 */

export const SOURCE_TYPES = ['CONFLUENCE_PAGE', 'UPLOAD_PDF', 'UPLOAD_DOCX', 'CONNECTOR'] as const;
export const SourceType = z.enum(SOURCE_TYPES);
export type SourceType = z.infer<typeof SourceType>;

export const SOURCE_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const SourceStatus = z.enum(SOURCE_STATUSES);
export type SourceStatus = z.infer<typeof SourceStatus>;

/** A Confluence page ID (S04-DR-001). */
export const CONFLUENCE_PAGE_ID_PATTERN = /^[0-9]{1,20}$/;
export const zConfluencePageId = z.string().max(20).regex(CONFLUENCE_PAGE_ID_PATTERN);

/**
 * Module detail codes, carried as `fieldErrors[].code` (S02-DR-014) under a catalog code such as
 * `VALIDATION_FAILED` or `PRECONDITION_FAILED`.
 */
export const SOURCE_FIELD_ERROR_CODES = {
  SOURCE_TOO_LARGE: 'CUSTOM:SOURCE_TOO_LARGE',
  CLAUSE_PATTERN_INVALID: 'CUSTOM:CLAUSE_PATTERN_INVALID',
  SOURCE_URL_FOREIGN_SITE: 'CUSTOM:SOURCE_URL_FOREIGN_SITE',
  SOURCE_URL_UNSUPPORTED: 'CUSTOM:SOURCE_URL_UNSUPPORTED',
  SOURCE_NOT_PUBLISHED: 'CUSTOM:SOURCE_NOT_PUBLISHED',
  SOURCE_VERSION_CHANGED: 'CUSTOM:SOURCE_VERSION_CHANGED',
  SPAN_OUT_OF_RANGE: 'CUSTOM:SPAN_OUT_OF_RANGE',
  TARGET_REQUIRED: 'CUSTOM:TARGET_REQUIRED',
  RATIONALE_REQUIRED: 'CUSTOM:RATIONALE_REQUIRED',
  ELEMENT_KEY_INVALID: 'CUSTOM:ELEMENT_KEY_INVALID',
  TOO_MANY_TARGETS: 'CUSTOM:TOO_MANY_TARGETS',
  SNAPSHOTS_DIFFER: 'CUSTOM:SNAPSHOTS_DIFFER',
} as const;
export type SourceFieldErrorCode =
  (typeof SOURCE_FIELD_ERROR_CODES)[keyof typeof SOURCE_FIELD_ERROR_CODES];

/** A clause-ID pattern override; the server checks that it compiles in RE2 (S04-DR-030). */
export const zClauseIdPattern = z.string().min(1).max(CLAUSE_ID_PATTERN_MAX_LENGTH);

const sourceVersion = z.number().int().min(1).max(2_147_483_647);

/**
 * The source to import. R1 accepts the two Confluence kinds; `UPLOAD` (R2) and `CONNECTOR` (R3)
 * are part of the contract so consumers can code against them, and an R1 server refuses them.
 */
export const ImportSourceSelector = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('CONFLUENCE_PAGE'), pageId: zConfluencePageId }),
  z.strictObject({ kind: z.literal('CONFLUENCE_URL'), url: z.string().min(1).max(2048) }),
  z.strictObject({
    kind: z.literal('UPLOAD'),
    uploadId: zId('upl'),
    sourceId: zSrcId.optional(),
  }),
  z.strictObject({
    kind: z.literal('CONNECTOR'),
    connectorKey: z.string().min(1).max(128),
    externalId: z.string().min(1).max(256),
    version: z.string().min(1).max(64).optional(),
  }),
]);
export type ImportSourceSelector = z.infer<typeof ImportSourceSelector>;

export const ImportSourceInput = z.strictObject({
  source: ImportSourceSelector,
  expectedVersion: sourceVersion.optional(),
  clauseIdPattern: zClauseIdPattern.optional(),
  /** When given, the coverage ledger is opened in the same transaction. */
  procedureId: zId('prc').optional(),
});
export type ImportSourceInput = z.infer<typeof ImportSourceInput>;

export const MatchSummary = z.record(ClauseDiffKind, z.number().int().min(0).max(1_000_000));
export type MatchSummary = z.infer<typeof MatchSummary>;

export const ImportSourceResult = z.strictObject({
  sourceId: zSrcId,
  snapshotId: zSnpId,
  sourceVersion,
  alreadyImported: z.boolean(),
  contentHash: zSha256,
  clauseCount: z.number().int().min(0).max(1_000_000),
  warnings: z.array(SnapshotWarning).max(500),
  matchSummary: MatchSummary.optional(),
  ledger: z
    .strictObject({
      created: z.number().int().min(0).max(1_000_000),
      existing: z.number().int().min(0).max(1_000_000),
    })
    .optional(),
});
export type ImportSourceResult = z.infer<typeof ImportSourceResult>;

export const REFRESH_SOURCE_MODES = ['CHECK_ONLY', 'CHECK_AND_IMPORT'] as const;

export const RefreshSourceInput = z.strictObject({
  sourceId: zSrcId,
  mode: z.enum(REFRESH_SOURCE_MODES),
});
export type RefreshSourceInput = z.infer<typeof RefreshSourceInput>;

export const RefreshSourceResult = z.strictObject({
  sourceId: zSrcId,
  latestKnownVersion: sourceVersion,
  lastImportedVersion: sourceVersion.nullable(),
  detected: z.boolean(),
  snapshotId: zSnpId.optional(),
  lastSuccessfulCheckAt: zInstant,
  detectionModel: z.literal('EVENTUAL'),
});
export type RefreshSourceResult = z.infer<typeof RefreshSourceResult>;

/** `archiveSource` and `restoreSource`; the expected revision travels in the envelope. */
export const SourceRefInput = z.strictObject({ sourceId: zSrcId });
export type SourceRefInput = z.infer<typeof SourceRefInput>;

export const SourceStatusResult = z.strictObject({ sourceId: zSrcId, status: SourceStatus });
export type SourceStatusResult = z.infer<typeof SourceStatusResult>;

export const SetSourceMonitoringInput = z.strictObject({
  sourceId: zSrcId,
  checkIntervalSeconds: z
    .number()
    .int()
    .min(SOURCE_CHECK_INTERVAL_SECONDS.min)
    .max(SOURCE_CHECK_INTERVAL_SECONDS.max),
});
export type SetSourceMonitoringInput = z.infer<typeof SetSourceMonitoringInput>;

export const SetSourceMonitoringResult = z.strictObject({ nextCheckAt: zInstant });
export type SetSourceMonitoringResult = z.infer<typeof SetSourceMonitoringResult>;
