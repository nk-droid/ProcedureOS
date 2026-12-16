import { z } from 'zod';
import { SOURCE_LIMITS } from './limits.js';

/**
 * The canonical block model of a source body (S04 design §3.7, S04-DR-020–024). Text is
 * normalized (NFC, zero-width characters removed, NBSP as space, whitespace collapsed, trimmed);
 * offsets are UTF-16 code units over that text. No raw ADF or XHTML ever leaves the server: blocks
 * carry plain text plus typed inline marks only (S04-DR-053).
 */

export const SOURCE_BLOCK_KINDS = [
  'HEADING',
  'PARAGRAPH',
  'LIST_ITEM',
  'TABLE_ROW',
  'TABLE_CELL',
  'PANEL',
  'EXPAND',
  'QUOTE',
  'CODE',
  'RULE',
  'TASK_ITEM',
  'DECISION_ITEM',
  'MACRO_PLACEHOLDER',
] as const;
export const SourceBlockKind = z.enum(SOURCE_BLOCK_KINDS);
export type SourceBlockKind = z.infer<typeof SourceBlockKind>;

export const SOURCE_MARK_KINDS = ['STRONG', 'EM', 'CODE', 'LINK', 'MENTION', 'STATUS'] as const;
export const SourceMarkKind = z.enum(SOURCE_MARK_KINDS);
export type SourceMarkKind = z.infer<typeof SourceMarkKind>;

/** Link marks keep only these schemes; nothing is dereferenced (S04-DR-024). */
export const SOURCE_LINK_SCHEMES = ['http:', 'https:', 'mailto:'] as const;

export const SOURCE_BODY_FORMATS = ['ADF', 'STORAGE', 'PDF', 'DOCX', 'CONNECTOR'] as const;
export const SourceBodyFormat = z.enum(SOURCE_BODY_FORMATS);
export type SourceBodyFormat = z.infer<typeof SourceBodyFormat>;

/** `b` plus the 1-based dotted structural path, e.g. `b3.2.1`. */
export const SOURCE_BLOCK_ID_PATTERN = /^b[1-9]\d{0,5}(?:\.[1-9]\d{0,5}){0,31}$/;
export const zSourceBlockId = z.string().max(224).regex(SOURCE_BLOCK_ID_PATTERN);

/** `norm@1.0.0`, `seg@1.0.0`, `match@1.0.0`. */
export const COMPONENT_VERSION_PATTERN =
  /^[a-z]{2,8}@(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
export const zComponentVersion = z.string().max(24).regex(COMPONENT_VERSION_PATTERN);

const offset = z.number().int().min(0).max(SOURCE_LIMITS.rawBodyBytes);

export const SourceMark = z
  .strictObject({
    start: offset,
    end: offset,
    kind: SourceMarkKind,
    /** LINK only; `http`, `https` or `mailto`. */
    href: z.string().max(2048).optional(),
  })
  .refine((mark) => mark.end > mark.start, 'A mark spans at least one code unit')
  .refine(
    (mark) => (mark.kind === 'LINK') === (mark.href !== undefined),
    'Only LINK marks carry an href',
  );
export type SourceMark = z.infer<typeof SourceMark>;

export const SourceBlock = z.strictObject({
  blockId: zSourceBlockId,
  kind: SourceBlockKind,
  level: z
    .union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)])
    .optional(),
  /** Normalized texts of the enclosing headings, outermost first (CONFIDENTIAL). */
  headingPath: z.array(z.string().max(SOURCE_LIMITS.clauseTextUnits)).max(6),
  /** 1-based item positions from the outermost list down, for list, task and decision items. */
  listPath: z.array(z.number().int().min(1).max(100_000)).min(1).max(32).optional(),
  table: z
    .strictObject({
      tableIndex: z.number().int().min(1).max(SOURCE_LIMITS.blocks),
      row: z.number().int().min(1).max(SOURCE_LIMITS.blocks),
      col: z.number().int().min(1).max(1_000).optional(),
    })
    .optional(),
  /** Normalized text (S04-DR-021); empty only for rules and placeholders. */
  text: z.string().max(SOURCE_LIMITS.rawBodyBytes),
  marks: z.array(SourceMark).max(100_000).optional(),
  /** JSON pointer into the ADF document, or an element path into the storage XHTML. */
  sourcePath: z.string().max(4096),
  /** MACRO_PLACEHOLDER only: what was not rendered (macro name only, never its content). */
  unsupported: z
    .strictObject({
      nodeType: z.string().max(128),
      macroName: z.string().max(128).optional(),
    })
    .optional(),
});
export type SourceBlock = z.infer<typeof SourceBlock>;

export const SourceBlockModel = z.strictObject({
  normalizerVersion: zComponentVersion,
  bodyFormat: SourceBodyFormat,
  blocks: z.array(SourceBlock).max(SOURCE_LIMITS.blocks),
});
export type SourceBlockModel = z.infer<typeof SourceBlockModel>;
