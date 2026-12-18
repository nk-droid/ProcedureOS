import type { SourceDiffEntry } from '@procedureos/contracts';
import type { DraftingClause } from './clauses.js';
import type { ReviewItemInput } from './review-items.js';

/*
 * Patch scope (pure): from the clause diff between the base version's snapshot and the new one,
 * the clauses the passes see (added or reworded) and the review items for the base: an element
 * that cites a removed clause must be revisited, one that cites a reworded clause checked.
 * Editorial changes and moves need nothing.
 */

const SEEN: ReadonlySet<SourceDiffEntry['kind']> = new Set(['ADDED', 'MODIFIED', 'MODIFIED_MOVED']);
const REWORDED: ReadonlySet<SourceDiffEntry['kind']> = new Set(['MODIFIED', 'MODIFIED_MOVED']);

export type PatchScope = {
  /** Clauses of the new snapshot the passes read, in order. */
  readonly changed: DraftingClause[];
  readonly removed: { readonly anchor: string; readonly clauseId: string }[];
  readonly reworded: { readonly anchor: string; readonly clauseId: string }[];
};

export function patchScope(
  entries: readonly SourceDiffEntry[],
  clauses: readonly DraftingClause[],
): PatchScope {
  const byId = new Map(clauses.map((c) => [c.clauseId, c]));
  const changed = new Set<string>();
  const removed: PatchScope['removed'] = [];
  const reworded: PatchScope['reworded'] = [];
  for (const entry of entries) {
    if (SEEN.has(entry.kind)) for (const id of entry.toClauseIds ?? []) changed.add(id);
    if (
      entry.kind === 'REMOVED' &&
      entry.fromAnchor !== undefined &&
      entry.fromClauseId !== undefined
    ) {
      removed.push({ anchor: entry.fromAnchor, clauseId: entry.fromClauseId });
    }
    const to = entry.toClauseIds?.[0];
    if (REWORDED.has(entry.kind) && entry.fromAnchor !== undefined && to !== undefined) {
      reworded.push({ anchor: entry.fromAnchor, clauseId: to });
    }
  }
  return {
    changed: [...changed]
      .map((id) => byId.get(id))
      .filter((c): c is DraftingClause => c !== undefined)
      .sort((a, b) => a.seq - b.seq),
    removed,
    reworded,
  };
}

const PREFIX = 'source-clause:';

/** JSON pointers of the elements (not the source map) that cite `anchor`. */
export function elementsCiting(document: unknown, anchor: string): string[] {
  const wanted = `${PREFIX}${anchor}`;
  const found = new Set<string>();
  const escape = (key: string) => key.replace(/~/g, '~0').replace(/\//g, '~1');
  const visit = (value: unknown, path: string[], depth: number): void => {
    if (depth > 40) return;
    if (value === wanted) {
      const at = path.lastIndexOf('provenance');
      if (at > 0) found.add(`/${path.slice(0, at).map(escape).join('/')}`);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, i) => {
        visit(entry, [...path, String(i)], depth + 1);
      });
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, entry] of Object.entries(value)) visit(entry, [...path, key], depth + 1);
    }
  };
  visit(document, [], 0);
  return [...found].sort();
}

export function baseClauseReviews(base: unknown, scope: PatchScope): ReviewItemInput[] {
  const reviews: ReviewItemInput[] = [];
  for (const { anchor, clauseId } of scope.removed) {
    for (const pointer of elementsCiting(base, anchor)) {
      reviews.push({
        kind: 'CLAUSE_REMOVED',
        severity: 'BLOCKING',
        code: 'CITED_CLAUSE_REMOVED',
        clauseIds: [clauseId],
        pointer,
        detail:
          'This element cites a clause the new source version no longer has; revise or remove it.',
      });
    }
  }
  for (const { anchor, clauseId } of scope.reworded) {
    for (const pointer of elementsCiting(base, anchor)) {
      reviews.push({
        kind: 'CLAUSE_CHANGED',
        severity: 'ADVISORY',
        code: 'CITED_CLAUSE_CHANGED',
        clauseIds: [clauseId],
        pointer,
        detail:
          'The clause this element cites was reworded; check that the element still matches it.',
      });
    }
  }
  return reviews;
}
