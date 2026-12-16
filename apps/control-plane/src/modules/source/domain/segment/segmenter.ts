import { sha256Of, SNAPSHOT_WARNINGS_MAX, SOURCE_LIMITS } from '@procedureos/contracts';
import type {
  ClauseSpan,
  ClauseStructureKind,
  OperativeHint,
  Sha256,
  SnapshotWarning,
  SourceBlock,
  SourceBlockKind,
  SourceBlockModel,
} from '@procedureos/contracts';
import { looseText } from '../normalize/text.js';
import { dedupeAnchors, derivedAnchor, explicitAnchor } from './anchors.js';
import type { ClauseIdMatcher } from './clause-id.js';
import { operativeHint } from './operative-hint.js';

/** Any change to segmentation output for the same block model bumps this. */
export const SEGMENTER_VERSION = 'seg@1.0.0';

/**
 * Clause segmentation (S04 design §5.6, S04-DR-030 – S04-DR-036, S04-DR-009). Pure and
 * deterministic. Boundaries (S04-DR-031):
 * - a heading with an explicit ID opens a clause with the heading and the following non-heading
 *   blocks, until a heading of equal or higher level or the next block with an ID;
 * - a paragraph, list item or table row with an ID opens a clause that absorbs the following
 *   deeper list items (a list item: its own nested items);
 * - without IDs, each paragraph, list item and table row is its own clause;
 * - headings without an ID only shape heading paths (any heading ends an open non-heading
 *   clause); rules and placeholders never form or join clauses.
 * Clause text joins block texts with `\n`. Clauses over 20,000 UTF-16 units split at the last
 * sentence end before the limit into `CONTINUATION` parts (`<anchor>.c2`, …) and are never
 * truncated. Ordinals count clauses per heading path.
 */

export type SegmentedClause = {
  /** 1-based document order. */
  readonly seq: number;
  readonly anchor: string;
  readonly explicitClauseId?: string;
  readonly headingPath: readonly string[];
  readonly ordinal: number;
  readonly structureKind: ClauseStructureKind;
  readonly blockIds: readonly string[];
  readonly spans: readonly ClauseSpan[];
  readonly text: string;
  readonly textLength: number;
  readonly contentHash: Sha256;
  readonly looseHash: Sha256;
  readonly operativeHint: OperativeHint;
};

export type SegmentResult =
  | {
      readonly ok: true;
      readonly clauses: readonly SegmentedClause[];
      readonly warnings: readonly SnapshotWarning[];
    }
  | {
      readonly ok: false;
      readonly failure: { readonly kind: 'SOURCE_TOO_LARGE'; readonly limit: 'clauses' };
    };

const STRUCTURE: Readonly<Record<SourceBlockKind, ClauseStructureKind | null>> = {
  HEADING: 'HEADING_SECTION',
  PARAGRAPH: 'PARAGRAPH',
  PANEL: 'PARAGRAPH',
  EXPAND: 'PARAGRAPH',
  QUOTE: 'PARAGRAPH',
  CODE: 'PARAGRAPH',
  LIST_ITEM: 'LIST_ITEM',
  TASK_ITEM: 'LIST_ITEM',
  DECISION_ITEM: 'LIST_ITEM',
  TABLE_ROW: 'TABLE_ROW',
  TABLE_CELL: 'TABLE_ROW',
  RULE: null,
  MACRO_PLACEHOLDER: null,
};

type Draft = {
  readonly kind: ClauseStructureKind;
  readonly explicitId?: string;
  readonly blocks: SourceBlock[];
  /** Heading level of a heading section. */
  readonly level: number;
};

function absorbs(open: Draft, block: SourceBlock): boolean {
  if (open.kind === 'HEADING_SECTION') return true;
  const first = open.blocks[0];
  if (open.explicitId === undefined || first === undefined) return false;
  if (first.listPath !== undefined) return block.blockId.startsWith(`${first.blockId}.`);
  return (block.listPath?.length ?? 0) > 0;
}

function draft(model: SourceBlockModel, matcher: ClauseIdMatcher): Draft[] {
  const drafts: Draft[] = [];
  let open: Draft | undefined;
  const close = () => {
    if (open !== undefined) drafts.push(open);
    open = undefined;
  };
  for (const block of model.blocks) {
    const kind = STRUCTURE[block.kind];
    if (block.kind === 'HEADING') {
      const id = matcher.match(block.text);
      const level = block.level ?? 1;
      if (
        open !== undefined &&
        (id !== undefined || open.kind !== 'HEADING_SECTION' || open.level >= level)
      ) {
        close();
      }
      if (id !== undefined)
        open = { kind: 'HEADING_SECTION', explicitId: id, blocks: [block], level };
      continue;
    }
    if (kind === null) continue;
    // Code is never an identifier source.
    const id = block.kind === 'CODE' ? undefined : matcher.match(block.text);
    if (id !== undefined) {
      close();
      open = { kind, explicitId: id, blocks: [block], level: 0 };
    } else if (open !== undefined && absorbs(open, block)) {
      open.blocks.push(block);
    } else {
      close();
      drafts.push({ kind, blocks: [block], level: 0 });
    }
  }
  close();
  return drafts;
}

type Piece = {
  readonly kind: ClauseStructureKind;
  readonly explicitId?: string;
  readonly headingPath: readonly string[];
  readonly ordinal: number;
  readonly anchor: string;
  readonly spans: readonly ClauseSpan[];
  readonly text: string;
};

const SENTENCE_END = new Set(['.', '!', '?', '。']);
const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

/** `[start, end)` ranges of at most `limit` units; each cut skips the one space it falls on. */
export function splitRanges(
  text: string,
  limit: number = SOURCE_LIMITS.clauseTextUnits,
): [number, number][] {
  const ranges: [number, number][] = [];
  let start = 0;
  while (text.length - start > limit) {
    const windowEnd = start + limit;
    let cut = -1;
    for (let i = windowEnd; i > start; i -= 1) {
      if (isSpace(text[i]) && SENTENCE_END.has(text[i - 1] ?? '')) {
        cut = i;
        break;
      }
    }
    if (cut < 0) {
      for (let i = windowEnd; i > start; i -= 1) {
        if (isSpace(text[i])) {
          cut = i;
          break;
        }
      }
    }
    if (cut > start) {
      ranges.push([start, cut]);
      start = cut + 1;
    } else {
      // No space at all: cut hard, never inside a surrogate pair.
      let hard = windowEnd;
      const unit = text.charCodeAt(hard - 1);
      if (unit >= 0xd800 && unit <= 0xdbff) hard -= 1;
      ranges.push([start, hard]);
      start = hard;
    }
  }
  ranges.push([start, text.length]);
  return ranges;
}

/** Spans of the clause-text range `[from, to)`, with offsets relative to `from`. */
function sliceSpans(spans: readonly ClauseSpan[], from: number, to: number): ClauseSpan[] {
  const out: ClauseSpan[] = [];
  for (const span of spans) {
    const length = span.charEnd - span.charStart;
    const lo = Math.max(from, span.clauseOffset);
    const hi = Math.min(to, span.clauseOffset + length);
    if (hi <= lo) continue;
    out.push({
      blockId: span.blockId,
      charStart: span.charStart + (lo - span.clauseOffset),
      charEnd: span.charStart + (hi - span.clauseOffset),
      clauseOffset: lo - from,
    });
  }
  return out;
}

/** Segments a block model into clauses with anchors, hashes and hints. */
export function segment(model: SourceBlockModel, matcher: ClauseIdMatcher): SegmentResult {
  const warnings: SnapshotWarning[] = [];
  const ordinals = new Map<string, number>();

  const pieces: Piece[] = draft(model, matcher).map((d) => {
    const spans: ClauseSpan[] = [];
    let offset = 0;
    for (const block of d.blocks) {
      spans.push({
        blockId: block.blockId,
        charStart: 0,
        charEnd: block.text.length,
        clauseOffset: offset,
      });
      offset += block.text.length + 1;
    }
    const text = d.blocks.map((b) => b.text).join('\n');
    const headingPath = d.blocks[0]?.headingPath ?? [];
    const section = headingPath.join('\u0000');
    const ordinal = (ordinals.get(section) ?? 0) + 1;
    ordinals.set(section, ordinal);
    const anchor =
      d.explicitId === undefined
        ? derivedAnchor(headingPath, ordinal, sha256Of(looseText(text)))
        : explicitAnchor(d.explicitId);
    const piece: Piece = { kind: d.kind, headingPath, ordinal, anchor, spans, text };
    return d.explicitId === undefined ? piece : { ...piece, explicitId: d.explicitId };
  });

  // Duplicate anchors get ~2, ~3 in document order; a repeated explicit ID is reported.
  const unique = dedupeAnchors(pieces.map((p) => p.anchor));
  const deduped = pieces.map((p, i) => {
    const anchor = unique[i] ?? p.anchor;
    if (anchor !== p.anchor && p.explicitId !== undefined) {
      warnings.push({
        code: 'CLAUSE_ID_DUPLICATE',
        blockId: p.spans[0]?.blockId ?? 'b1',
        detail: p.explicitId,
      });
    }
    return { ...p, anchor };
  });

  // Long clauses split into continuation parts (S04-AC-026).
  const parts: Piece[] = [];
  for (const p of deduped) {
    const ranges = splitRanges(p.text);
    if (ranges.length > 1) {
      const warning: SnapshotWarning = {
        code: 'CLAUSE_SPLIT',
        blockId: p.spans[0]?.blockId ?? 'b1',
      };
      if (p.explicitId !== undefined) warning.detail = p.explicitId;
      warnings.push(warning);
    }
    ranges.forEach(([from, to], k) => {
      parts.push({
        ...p,
        kind: k === 0 ? p.kind : 'CONTINUATION',
        anchor: k === 0 ? p.anchor : `${p.anchor}.c${String(k + 1)}`,
        spans: ranges.length === 1 ? p.spans : sliceSpans(p.spans, from, to),
        text: p.text.slice(from, to),
      });
    });
  }
  if (parts.length > SOURCE_LIMITS.clauses) {
    return { ok: false, failure: { kind: 'SOURCE_TOO_LARGE', limit: 'clauses' } };
  }

  const anchors = dedupeAnchors(parts.map((p) => p.anchor));
  const clauses = parts.map((p, i): SegmentedClause => {
    const clause: SegmentedClause = {
      seq: i + 1,
      anchor: anchors[i] ?? p.anchor,
      headingPath: p.headingPath,
      ordinal: p.ordinal,
      structureKind: p.kind,
      blockIds: [...new Set(p.spans.map((s) => s.blockId))],
      spans: p.spans,
      text: p.text,
      textLength: p.text.length,
      contentHash: sha256Of(p.text),
      looseHash: sha256Of(looseText(p.text)),
      operativeHint: operativeHint(p.text),
    };
    return p.explicitId === undefined ? clause : { ...clause, explicitClauseId: p.explicitId };
  });
  return { ok: true, clauses, warnings: warnings.slice(0, SNAPSHOT_WARNINGS_MAX) };
}
