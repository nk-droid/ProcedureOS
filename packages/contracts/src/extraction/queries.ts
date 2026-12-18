import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';
import {
  DraftingFallbackReason,
  DraftingKind,
  DraftingMode,
  DraftingPassKey,
  DraftingPassStatus,
  DraftingReviewItemKind,
  DraftingReviewSeverity,
  DraftingRunStatus,
  DraftingStage,
} from './enums.js';

/*
 * Drafting run reads (`procedure.read` on the run's procedure). Views carry clause IDs, item keys,
 * codes and counts, never clause text: the text stays behind the source viewer re-check.
 */

export const GetDraftingRunParams = z.strictObject({ runId: zId('exr') });
export type GetDraftingRunParams = z.output<typeof GetDraftingRunParams>;

export const ListDraftingRunsParams = z.strictObject({ sourceId: zId('src') });
export type ListDraftingRunsParams = z.output<typeof ListDraftingRunsParams>;

export const DraftingReviewItem = z.strictObject({
  /** Stable within the run: `<kind>:<n>`. */
  id: z.string().min(1).max(64),
  kind: DraftingReviewItemKind,
  severity: DraftingReviewSeverity,
  /** A detector rule (`EI-01`), a compiler code or a pipeline code. */
  code: z.string().min(1).max(64),
  clauseIds: z.array(zId('cls')).max(50),
  /** The item it concerns, e.g. `step:inspectFirstArticle`. */
  item: z.string().max(120).nullable(),
  /** Where in the draft, as a JSON pointer, when the element was placed. */
  pointer: z.string().max(512).nullable(),
  /** A fixed explanation; never source text. */
  detail: z.string().max(500),
});
export type DraftingReviewItem = z.output<typeof DraftingReviewItem>;

export const DraftingDiagnosticView = z.strictObject({
  code: z.string().min(1).max(64),
  severity: z.enum(['ERROR', 'WARNING', 'INFO', 'HINT']),
  pointer: z.string().max(512),
  message: z.string().max(1_000),
  fixHint: z.string().max(1_000).nullable(),
});
export type DraftingDiagnosticView = z.output<typeof DraftingDiagnosticView>;

export const DraftingPassView = z.strictObject({
  key: DraftingPassKey,
  /** Compile-repair rounds count from 1; the other passes run once. */
  round: z.number().int().min(1).max(10),
  status: DraftingPassStatus,
  calls: z.number().int().min(0).max(100),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  durationMs: z.number().int().min(0),
  itemCount: z.number().int().min(0),
  /** `AI_OUTPUT_REJECTED`, `AI_UNAVAILABLE`, ...: a catalog or provider code. */
  failure: z.string().max(64).nullable(),
});
export type DraftingPassView = z.output<typeof DraftingPassView>;

export const DraftingRunView = z.strictObject({
  runId: zId('exr'),
  sourceId: zId('src'),
  snapshotId: zId('snp'),
  /** Patch runs: the snapshot the base version was drafted from. */
  baseSnapshotId: zId('snp').nullable(),
  procedureId: zId('prc'),
  baseVersionId: zId('pv').nullable(),
  requestedMode: DraftingMode,
  /** What ran; `SKELETON` with `fallbackReason` when AI was asked for and not used. */
  mode: DraftingMode,
  kind: DraftingKind,
  status: DraftingRunStatus,
  stage: DraftingStage,
  fallbackReason: DraftingFallbackReason.nullable(),
  passes: z.array(DraftingPassView).max(20),
  coverage: z.strictObject({
    total: z.number().int().min(0),
    covered: z.array(zId('cls')).max(2_000),
    uncovered: z.array(zId('cls')).max(2_000),
  }),
  reviewItems: z.array(DraftingReviewItem).max(500),
  diagnostics: z.strictObject({
    errors: z.number().int().min(0),
    warnings: z.number().int().min(0),
    remaining: z.array(DraftingDiagnosticView).max(200),
  }),
  draftId: zId('drf').nullable(),
  counts: z.strictObject({
    items: z.number().int().min(0),
    groundingFailures: z.number().int().min(0),
    repairRounds: z.number().int().min(0),
    providerCalls: z.number().int().min(0),
  }),
  tokens: z.strictObject({
    input: z.number().int().min(0),
    output: z.number().int().min(0),
  }),
  latencyMs: z.number().int().min(0).nullable(),
  provider: z.strictObject({ key: z.string().max(32), model: z.string().max(128) }).nullable(),
  promptHashes: z.record(z.string().max(64), z.string().max(71)),
  error: z.strictObject({ code: z.string().max(64), reason: z.string().max(200) }).nullable(),
  createdAt: zInstant,
  startedAt: zInstant.nullable(),
  completedAt: zInstant.nullable(),
});
export type DraftingRunView = z.output<typeof DraftingRunView>;

export const DraftingRunSummary = z.strictObject({
  runId: zId('exr'),
  snapshotId: zId('snp'),
  procedureId: zId('prc'),
  baseVersionId: zId('pv').nullable(),
  requestedMode: DraftingMode,
  mode: DraftingMode,
  kind: DraftingKind,
  status: DraftingRunStatus,
  stage: DraftingStage,
  fallbackReason: DraftingFallbackReason.nullable(),
  draftId: zId('drf').nullable(),
  reviewItemCount: z.number().int().min(0),
  uncoveredClauseCount: z.number().int().min(0),
  createdAt: zInstant,
  completedAt: zInstant.nullable(),
});
export type DraftingRunSummary = z.output<typeof DraftingRunSummary>;
