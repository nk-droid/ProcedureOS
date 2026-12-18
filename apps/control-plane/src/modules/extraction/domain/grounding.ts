import type { GroundingClass } from '@procedureos/contracts';
import type { Citation } from '../schemas/passes.js';
import type { RefClause } from './clauses.js';
import { normalizeText } from './clauses.js';
import type { ReviewItemInput } from './review-items.js';

/*
 * Grounding verification (S07 design §5.4, pure). Every item must cite clauses of this snapshot
 * (by local ref) with quotes that appear in the clause text verbatim once whitespace and
 * typography are normalized. A quote found only in one other clause is relocated there with an
 * advisory; an item left without any verified citation is dropped from the draft and becomes a
 * blocking review item.
 */

/** Quotes shorter than this must be the whole clause (S07 §5.4). */
export const MIN_QUOTE_LENGTH = 12;

export type Verification = 'VERIFIED' | 'RELOCATED_CROSS_CLAUSE';

export type GroundedRef = {
  readonly clauseId: string;
  readonly anchor: string;
  readonly ref: string;
  readonly verification: Verification;
};

export type GroundedMeta = {
  readonly refs: readonly GroundedRef[];
  readonly grounding: GroundingClass;
  /** A cited clause tripped the embedded-instruction detector. */
  readonly flagged: boolean;
};

export type CitationOutcome =
  | { readonly ok: true; readonly ref: GroundedRef }
  | {
      readonly ok: false;
      readonly reason: 'UNKNOWN_CLAUSE' | 'QUOTE_TOO_SHORT' | 'QUOTE_NOT_FOUND';
    };

/** The clauses a run may cite, with their normalized text computed once. */
export type GroundingIndex = {
  readonly byRef: ReadonlyMap<string, RefClause>;
  readonly normalized: ReadonlyMap<string, string>;
  readonly flagged: ReadonlySet<string>;
};

export function groundingIndex(
  clauses: readonly RefClause[],
  flaggedClauseIds: Iterable<string> = [],
): GroundingIndex {
  return {
    byRef: new Map(clauses.map((c) => [c.ref, c])),
    normalized: new Map(clauses.map((c) => [c.ref, normalizeText(c.text)])),
    flagged: new Set(flaggedClauseIds),
  };
}

export function verifyCitation(index: GroundingIndex, citation: Citation): CitationOutcome {
  const clause = index.byRef.get(citation.ref);
  if (clause === undefined) return { ok: false, reason: 'UNKNOWN_CLAUSE' };
  const quote = normalizeText(citation.quote);
  const text = index.normalized.get(citation.ref) ?? '';
  if (quote.length === 0) return { ok: false, reason: 'QUOTE_NOT_FOUND' };
  if (quote.length < MIN_QUOTE_LENGTH && quote !== text) {
    return { ok: false, reason: 'QUOTE_TOO_SHORT' };
  }
  if (text.includes(quote)) {
    return {
      ok: true,
      ref: {
        clauseId: clause.clauseId,
        anchor: clause.anchor,
        ref: clause.ref,
        verification: 'VERIFIED',
      },
    };
  }
  const elsewhere = [...index.normalized.entries()].filter(
    ([ref, other]) => ref !== citation.ref && other.includes(quote),
  );
  const only = elsewhere.length === 1 ? index.byRef.get(elsewhere[0]?.[0] ?? '') : undefined;
  if (only === undefined) return { ok: false, reason: 'QUOTE_NOT_FOUND' };
  return {
    ok: true,
    ref: {
      clauseId: only.clauseId,
      anchor: only.anchor,
      ref: only.ref,
      verification: 'RELOCATED_CROSS_CLAUSE',
    },
  };
}

export type Grounded<T> = T & GroundedMeta & { readonly itemId: string };

export type GroundingResult<T> = {
  readonly kept: Grounded<T>[];
  readonly dropped: number;
  readonly reviews: ReviewItemInput[];
};

/**
 * Verifies every citation of every item. `itemId` names the item in review items
 * (`step:collectIdentity`).
 */
export function groundItems<
  T extends { readonly citations: readonly Citation[]; readonly grounding: GroundingClass },
>(
  index: GroundingIndex,
  items: readonly T[],
  itemId: (item: T, n: number) => string,
): GroundingResult<T> {
  const kept: Grounded<T>[] = [];
  const reviews: ReviewItemInput[] = [];
  let dropped = 0;
  items.forEach((item, n) => {
    const id = itemId(item, n);
    const refs: GroundedRef[] = [];
    const failedClauses: string[] = [];
    for (const citation of item.citations) {
      const outcome = verifyCitation(index, citation);
      if (outcome.ok) {
        if (!refs.some((r) => r.clauseId === outcome.ref.clauseId)) refs.push(outcome.ref);
        if (outcome.ref.verification === 'RELOCATED_CROSS_CLAUSE') {
          reviews.push({
            kind: 'GROUNDING_MISMATCH',
            severity: 'ADVISORY',
            code: 'RELOCATED_CROSS_CLAUSE',
            clauseIds: [outcome.ref.clauseId],
            item: id,
            detail:
              'The quote was found in another clause than the one cited; the citation now points there.',
          });
        }
      } else {
        const cited = index.byRef.get(citation.ref);
        if (cited !== undefined) failedClauses.push(cited.clauseId);
      }
    }
    if (refs.length === 0) {
      dropped += 1;
      reviews.push({
        kind: 'UNGROUNDED_ITEM',
        severity: 'BLOCKING',
        code: 'NO_VERIFIED_CITATION',
        clauseIds: failedClauses,
        item: id,
        detail:
          'No quote of this item matches the cited source text, so it was left out of the draft.',
      });
      return;
    }
    kept.push({
      ...item,
      itemId: id,
      refs,
      grounding: item.grounding,
      flagged: refs.some((r) => index.flagged.has(r.clauseId)),
    });
  });
  return { kept, dropped, reviews };
}
