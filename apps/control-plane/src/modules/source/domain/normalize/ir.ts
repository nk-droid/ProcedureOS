import type { SnapshotWarningCode } from '@procedureos/contracts';

/**
 * The format-neutral tree both body parsers produce (ADF in `adf.ts`, storage XHTML in
 * `storage-xhtml.ts`). One emitter (`block-model.ts`) turns it into blocks, so the two
 * representations of a page yield the same block texts, heading paths and block IDs by
 * construction. Nothing here holds markup, scripts or URLs to fetch.
 */

export type InlineMarkKind = 'STRONG' | 'EM' | 'CODE' | 'LINK';

export type InlineMark = { readonly kind: InlineMarkKind; readonly href?: string };

export type InlineNode =
  | { readonly t: 'text'; readonly text: string; readonly marks: readonly InlineMark[] }
  | { readonly t: 'break' }
  /** Rendered `@mention`: no display name or account ID enters block text. */
  | { readonly t: 'mention' }
  | { readonly t: 'status'; readonly text: string }
  /** Content that renders nothing in block text but is reported. */
  | { readonly t: 'warning'; readonly code: SnapshotWarningCode; readonly detail: string };

export type ListItemKind = 'LIST_ITEM' | 'TASK_ITEM' | 'DECISION_ITEM';
export type ContainerKind = 'PANEL' | 'QUOTE' | 'EXPAND';

export type ListItemNode = { readonly children: readonly BlockNode[]; readonly path: string };
export type TableRowNode = {
  readonly cells: readonly (readonly BlockNode[])[];
  readonly path: string;
};

export type BlockNode =
  | {
      readonly t: 'heading';
      readonly level: number;
      readonly inlines: readonly InlineNode[];
      readonly path: string;
    }
  | { readonly t: 'paragraph'; readonly inlines: readonly InlineNode[]; readonly path: string }
  | {
      readonly t: 'list';
      readonly itemKind: ListItemKind;
      readonly items: readonly ListItemNode[];
      readonly path: string;
    }
  | { readonly t: 'table'; readonly rows: readonly TableRowNode[]; readonly path: string }
  | {
      readonly t: 'container';
      readonly kind: ContainerKind;
      readonly title?: readonly InlineNode[];
      readonly children: readonly BlockNode[];
      readonly path: string;
    }
  | { readonly t: 'code'; readonly text: string; readonly path: string }
  | { readonly t: 'rule'; readonly path: string }
  | {
      readonly t: 'placeholder';
      readonly code: SnapshotWarningCode;
      readonly nodeType: string;
      readonly macroName?: string;
      /** Image alt text (S04-DR-022); never macro content. */
      readonly text?: string;
      readonly path: string;
    }
  /** Layouts, excerpts and other wrappers whose children render in place. */
  | { readonly t: 'group'; readonly children: readonly BlockNode[] };

/** Thrown by the parsers when nesting exceeds what any editor produces. */
export class BodyTooDeepError extends Error {
  constructor() {
    super('source body nesting is too deep');
    this.name = 'BodyTooDeepError';
  }
}

/** Structural nesting a parser follows before giving up (block IDs carry at most 32 levels). */
export const MAX_BODY_DEPTH = 96;

const NAME_UNSAFE = /[^A-Za-z0-9_.:-]/g;

/** A node type or macro name as it may appear in warnings: bounded, no free text. */
export const safeName = (name: string): string =>
  name.replace(NAME_UNSAFE, '_').slice(0, 128) || '_';

/** Macro names that pull another page's content in (S04-DR-022). */
export const TRANSCLUSION_MACROS: ReadonlySet<string> = new Set(['include', 'excerpt-include']);

/** Macros that render nothing (anchors are link targets only). */
export const SILENT_MACROS: ReadonlySet<string> = new Set(['anchor']);

/** Macros whose body renders in place, as on the page. */
export const TRANSPARENT_MACROS: ReadonlySet<string> = new Set(['excerpt']);

/** `YYYY-MM-DD` (UTC) for an ADF date timestamp in epoch milliseconds, else undefined. */
export function isoDate(epochMillis: unknown): string | undefined {
  const millis = typeof epochMillis === 'string' ? Number(epochMillis) : epochMillis;
  if (typeof millis !== 'number' || !Number.isFinite(millis)) return undefined;
  // Years 0000–9999 only, so the rendering is always ten characters.
  if (millis < -62_167_219_200_000 || millis > 253_402_300_799_999) return undefined;
  return new Date(millis).toISOString().slice(0, 10);
}
