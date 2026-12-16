import { z } from 'zod';
import { zSourceBlockId } from './block-model.js';
import { zClsId, zSnpId, zSrcId } from './ids.js';
import { CLAUSE_ANCHOR_MAX_LENGTH, SOURCE_LIMITS } from './limits.js';
import { zSha256 } from './snapshot.js';

/**
 * Clauses, spans and the advisory clause diff (S04 design §3.3, §4.2; S04-DR-030–036,
 * S04-DR-040–042, S04-DR-050–052).
 */

export const CLAUSE_STRUCTURE_KINDS = [
  'HEADING_SECTION',
  'PARAGRAPH',
  'LIST_ITEM',
  'TABLE_ROW',
  'CONTINUATION',
] as const;
export const ClauseStructureKind = z.enum(CLAUSE_STRUCTURE_KINDS);
export type ClauseStructureKind = z.infer<typeof ClauseStructureKind>;

/** Advisory only (S04-DR-034): a deterministic English keyword classifier. */
export const OPERATIVE_HINTS = ['OPERATIVE', 'INFORMATIVE', 'UNKNOWN'] as const;
export const OperativeHint = z.enum(OPERATIVE_HINTS);
export type OperativeHint = z.infer<typeof OperativeHint>;

/** `contentHash` equal → NONE; `looseHash` equal → FORMAT_ONLY; else WORDING (S04-DR-041). */
export const TEXT_CHANGES = ['NONE', 'FORMAT_ONLY', 'WORDING'] as const;
export const TextChange = z.enum(TEXT_CHANGES);
export type TextChange = z.infer<typeof TextChange>;

/** `EDITORIAL` is a matched pair with `FORMAT_ONLY`; `SPLIT`/`MERGED` are R2 (S04-DR-043). */
export const CLAUSE_DIFF_KINDS = [
  'UNCHANGED',
  'EDITORIAL',
  'MODIFIED',
  'MOVED',
  'MODIFIED_MOVED',
  'ADDED',
  'REMOVED',
  'SPLIT',
  'MERGED',
] as const;
export const ClauseDiffKind = z.enum(CLAUSE_DIFF_KINDS);
export type ClauseDiffKind = z.infer<typeof ClauseDiffKind>;

/** `id:<ID>` or `h:<slugPath>/p<ordinal>~<hash8>`, with `~n` and `.cn` suffixes (S04-DR-032). */
export const zClauseAnchor = z.string().min(3).max(CLAUSE_ANCHOR_MAX_LENGTH);
/** `id:<ID>` or `ln:<anchor>@v<sourceVersion>` (S04-DR-033). */
export const zLineageKey = z.string().min(3).max(CLAUSE_ANCHOR_MAX_LENGTH);

const textOffset = z.number().int().min(0).max(SOURCE_LIMITS.rawBodyBytes);

/** A clause's slice of one block: `[charStart, charEnd)` of the block text at `clauseOffset`. */
export const ClauseSpan = z
  .strictObject({
    blockId: zSourceBlockId,
    charStart: textOffset,
    charEnd: textOffset,
    clauseOffset: z.number().int().min(0).max(SOURCE_LIMITS.clauseTextUnits),
  })
  .refine((span) => span.charEnd >= span.charStart, 'charEnd precedes charStart');
export type ClauseSpan = z.infer<typeof ClauseSpan>;

/** Everything about a clause except its text (S04 design §4.4 `getClauseRefs`). */
export const ClauseRef = z.strictObject({
  clauseId: zClsId,
  snapshotId: zSnpId,
  sourceId: zSrcId,
  seq: z.number().int().min(1).max(SOURCE_LIMITS.clauses),
  anchor: zClauseAnchor,
  lineageKey: zLineageKey,
  explicitClauseId: z.string().max(64).nullable(),
  ordinal: z.number().int().min(1).max(SOURCE_LIMITS.clauses),
  structureKind: ClauseStructureKind,
  blockIds: z.array(zSourceBlockId).min(1).max(SOURCE_LIMITS.blocks),
  spans: z.array(ClauseSpan).min(1).max(SOURCE_LIMITS.blocks),
  textLength: z.number().int().min(0).max(SOURCE_LIMITS.clauseTextUnits),
  contentHash: zSha256,
  looseHash: zSha256,
  operativeHint: OperativeHint,
  predecessorClauseId: zClsId.nullable(),
  matchKind: ClauseDiffKind.nullable(),
  matchSimilarity: z.number().min(0).max(1).nullable(),
  textChange: TextChange.nullable(),
});
export type ClauseRef = z.infer<typeof ClauseRef>;

/** A clause with its verbatim text, for a viewer who can currently read the page (S04-DR-131). */
export const ClauseView = ClauseRef.extend({
  origin: z.literal('SOURCE_VERBATIM'),
  headingPath: z.array(z.string().max(SOURCE_LIMITS.clauseTextUnits)).max(6),
  text: z.string().max(SOURCE_LIMITS.clauseTextUnits),
});
export type ClauseView = z.infer<typeof ClauseView>;

/** What a viewer without page access receives instead: no title, text or heading path. */
export const RestrictedItem = z.strictObject({
  id: z.string().max(32),
  restricted: z.literal(true),
});
export type RestrictedItem = z.infer<typeof RestrictedItem>;

export const ResolveSpanInput = z
  .strictObject({
    clauseId: zClsId,
    charStart: z.number().int().min(0).max(SOURCE_LIMITS.clauseTextUnits),
    charEnd: z.number().int().min(0).max(SOURCE_LIMITS.clauseTextUnits),
  })
  .refine((span) => span.charEnd > span.charStart, 'charEnd must follow charStart');
export type ResolveSpanInput = z.infer<typeof ResolveSpanInput>;

export const ResolvedSpan = z.strictObject({
  origin: z.literal('SOURCE_VERBATIM'),
  text: z.string().max(SOURCE_LIMITS.clauseTextUnits),
  quoteHash: zSha256,
  blockSpans: z.array(ClauseSpan).min(1).max(SOURCE_LIMITS.blocks),
});
export type ResolvedSpan = z.infer<typeof ResolvedSpan>;

export const SourceDiffEntry = z.strictObject({
  kind: ClauseDiffKind,
  fromClauseId: zClsId.optional(),
  toClauseIds: z.array(zClsId).min(1).max(3).optional(),
  fromAnchor: zClauseAnchor.optional(),
  toAnchor: zClauseAnchor.optional(),
  lineageKey: zLineageKey,
  similarity: z.number().min(0).max(1).optional(),
  textChange: TextChange.optional(),
});
export type SourceDiffEntry = z.infer<typeof SourceDiffEntry>;

/** Advisory clause-level diff between two snapshots of one source; S14 decides materiality. */
export const SourceDiff = z.strictObject({
  advisory: z.literal(true),
  fromSnapshotId: zSnpId,
  toSnapshotId: zSnpId,
  fromVersion: z.number().int().min(1).max(2_147_483_647),
  toVersion: z.number().int().min(1).max(2_147_483_647),
  summary: z.record(ClauseDiffKind, z.number().int().min(0).max(1_000_000)),
  entries: z.array(SourceDiffEntry).max(2 * SOURCE_LIMITS.clauses),
});
export type SourceDiff = z.infer<typeof SourceDiff>;
