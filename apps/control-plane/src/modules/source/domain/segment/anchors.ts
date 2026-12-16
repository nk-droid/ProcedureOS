import { HEADING_SLUG_MAX_LENGTH } from '@procedureos/contracts';

/**
 * Clause anchors (S04-DR-032) and lineage keys for unmatched clauses (S04-DR-033).
 * Explicit: `id:<ID>`. Derived: `h:<slugPath>/p<ordinal>~<hash8>`.
 */

const MARKS = /\p{M}/gu;
const NON_ALNUM = /[^a-z0-9]+/g;

/** Lowercase ASCII slug of a heading: accents stripped, other runs → `-`, at most 40 characters. */
export function slug(heading: string): string {
  const ascii = heading.normalize('NFKD').replace(MARKS, '').toLowerCase();
  const s = ascii.replace(NON_ALNUM, '-').replace(/^-+|-+$/g, '');
  const cut = s.slice(0, HEADING_SLUG_MAX_LENGTH).replace(/-+$/, '');
  return cut === '' ? '_' : cut;
}

/** Heading-path slugs joined by `/`; the root (no heading) is `_`. */
export const slugPath = (headingPath: readonly string[]): string =>
  headingPath.length === 0 ? '_' : headingPath.map(slug).join('/');

export const explicitAnchor = (id: string): string => `id:${id}`;

/** `looseHash` is `sha256:<hex>`; the anchor takes its first 8 hex characters. */
export const derivedAnchor = (
  headingPath: readonly string[],
  ordinal: number,
  looseHash: string,
): string => `h:${slugPath(headingPath)}/p${String(ordinal)}~${looseHash.slice(7, 15)}`;

/** Makes anchors unique in document order: the second `a` becomes `a~2`, the third `a~3`. */
export function dedupeAnchors(anchors: readonly string[]): string[] {
  const used = new Set<string>();
  const seen = new Map<string, number>();
  return anchors.map((anchor) => {
    let n = seen.get(anchor) ?? 0;
    let candidate = anchor;
    while (used.has(candidate)) {
      n += 1;
      candidate = `${anchor}~${String(n + 1)}`;
    }
    seen.set(anchor, n);
    used.add(candidate);
    return candidate;
  });
}

/**
 * The lineage key of a clause no predecessor matched: explicit IDs keep `id:<ID>`, derived
 * anchors get `ln:<anchor>@v<sourceVersion>` (S04-DR-033). Matched clauses inherit theirs.
 */
export const newLineageKey = (anchor: string, sourceVersion: number): string =>
  anchor.startsWith('id:') ? anchor : `ln:${anchor}@v${String(sourceVersion)}`;
