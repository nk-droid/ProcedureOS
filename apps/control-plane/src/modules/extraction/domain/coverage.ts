import type { DraftingClause } from './clauses.js';
import type { ReviewItemInput } from './review-items.js';

/*
 * Clause coverage (pure): which clauses in scope the draft cites. In scope are the operative and
 * unclassified clauses of the snapshot (a full draft) or the changed ones (a patch). A clause is
 * covered when any element of the document, or its source map, cites its anchor. Every uncovered
 * clause becomes an advisory review item; this is a signal for the author, not the S07 ledger.
 */

const PREFIX = 'source-clause:';

/** Every clause anchor the document cites, in provenance or the source map. */
export function citedAnchors(document: unknown): Set<string> {
  const anchors = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 40) return;
    if (typeof value === 'string') {
      if (value.startsWith(PREFIX)) anchors.add(value.slice(PREFIX.length));
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    if (typeof value === 'object' && value !== null) {
      for (const entry of Object.values(value)) visit(entry, depth + 1);
    }
  };
  visit(document, 0);
  return anchors;
}

export type Coverage = {
  readonly total: number;
  readonly covered: string[];
  readonly uncovered: string[];
  readonly reviews: ReviewItemInput[];
};

export function clauseCoverage(inScope: readonly DraftingClause[], document: unknown): Coverage {
  const anchors = citedAnchors(document);
  const scoped = inScope.filter((c) => c.operative !== 'INFORMATIVE');
  const covered: string[] = [];
  const uncovered: string[] = [];
  const reviews: ReviewItemInput[] = [];
  for (const clause of scoped) {
    if (anchors.has(clause.anchor)) {
      covered.push(clause.clauseId);
      continue;
    }
    uncovered.push(clause.clauseId);
    reviews.push({
      kind: 'UNMAPPED_CLAUSE',
      severity: 'ADVISORY',
      code: 'CLAUSE_NOT_CITED',
      clauseIds: [clause.clauseId],
      detail: `No element of the draft cites ${clause.label ?? clause.anchor}; map it or mark it informative.`,
    });
  }
  return { total: scoped.length, covered, uncovered, reviews };
}
