import { z } from 'zod';

/**
 * Source ingestion limits (S04-DR-009) and other S04 bounds. Exceeding a body, block or clause
 * limit is `VALIDATION_FAILED` with field error `CUSTOM:SOURCE_TOO_LARGE` at path
 * `limits.<name>`. A clause over `clauseTextUnits` is split into continuation clauses, never
 * truncated.
 */
export const SOURCE_LIMITS = {
  /** Raw page body, in bytes (5 MiB). */
  rawBodyBytes: 5 * 1024 * 1024,
  /** Blocks in one normalized block model. */
  blocks: 5_000,
  /** Clauses in one snapshot, continuation clauses included. */
  clauses: 2_000,
  /** Text of one clause, in UTF-16 code units. */
  clauseTextUnits: 20_000,
} as const;
export type SourceLimitName = keyof typeof SOURCE_LIMITS;

/** A per-source clause-ID pattern override (S04-DR-030): RE2 syntax, at most this long. */
export const CLAUSE_ID_PATTERN_MAX_LENGTH = 200;
/** An explicit clause identifier longer than this is ignored, not truncated. */
export const EXPLICIT_CLAUSE_ID_MAX_LENGTH = 64;
/** One heading slug in a derived anchor (S04-DR-032). */
export const HEADING_SLUG_MAX_LENGTH = 40;
/** Anchors and lineage keys are bounded so they stay index-friendly. */
export const CLAUSE_ANCHOR_MAX_LENGTH = 512;

/** Coverage ledger bounds (S04 design §3.4, §4.1). */
export const CLAUSE_TARGETS_MAX = 20;
export const CLAUSE_RATIONALE_MIN_LENGTH = 10;
export const CLAUSE_RATIONALE_MAX_LENGTH = 2_000;
export const LEDGER_SNAPSHOT_IDS_MAX = 10;
export const CLAUSE_SUGGESTIONS_MAX = 2_000;

/** Monitoring interval bounds and default (S04 design §3.5, S04-AC-024 neighbours). */
export const SOURCE_CHECK_INTERVAL_SECONDS = { min: 300, max: 86_400, default: 900 } as const;
/** Forge trigger delivery may be delayed by up to three minutes (S04 requirements §9.2). */
export const MAX_EXPECTED_EVENT_DELAY_SECONDS = 180;

/** Query pagination (S00 architecture §8.6). */
export const SOURCE_PAGE_SIZE = { default: 50, max: 200 } as const;

/**
 * Origin label of every API object that carries text (S04-DR-052): source text is
 * `SOURCE_VERBATIM`, reviewer rationale and targets are `REVIEWER`, extraction suggestions are
 * `AI_SUGGESTION` with the grounding class S07 supplied.
 */
export const TEXT_ORIGINS = ['SOURCE_VERBATIM', 'REVIEWER', 'AI_SUGGESTION'] as const;
export const TextOrigin = z.enum(TEXT_ORIGINS);
export type TextOrigin = z.infer<typeof TextOrigin>;
