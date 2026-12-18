import type {
  DraftingReviewItem,
  DraftingReviewItemKind,
  DraftingReviewSeverity,
} from '@procedureos/contracts';

/*
 * Review items (S07 §3.3, trimmed): what a person must look at in the draft. Built by pure code
 * from detector hits, grounding failures, placeholders and remaining diagnostics; never carries
 * source text, only clause IDs, item names, codes and fixed explanations.
 */

export type ReviewItemInput = {
  readonly kind: DraftingReviewItemKind;
  readonly severity: DraftingReviewSeverity;
  readonly code: string;
  readonly clauseIds?: readonly string[];
  readonly item?: string | null;
  readonly pointer?: string | null;
  readonly detail: string;
};

const MAX_DETAIL = 500;

/** Numbers items per kind in input order (`EMBEDDED_INSTRUCTION:1`, …) and de-duplicates. */
export function numberReviewItems(inputs: readonly ReviewItemInput[]): DraftingReviewItem[] {
  const seen = new Set<string>();
  const perKind = new Map<string, number>();
  const out: DraftingReviewItem[] = [];
  for (const input of inputs) {
    const clauseIds = [...new Set(input.clauseIds ?? [])].sort().slice(0, 50);
    const identity = JSON.stringify([input.kind, input.code, clauseIds, input.item ?? null]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const n = (perKind.get(input.kind) ?? 0) + 1;
    perKind.set(input.kind, n);
    out.push({
      id: `${input.kind}:${String(n)}`,
      kind: input.kind,
      severity: input.severity,
      code: input.code.slice(0, 64),
      clauseIds: clauseIds as DraftingReviewItem['clauseIds'],
      item: input.item ?? null,
      pointer: input.pointer ?? null,
      detail: input.detail.slice(0, MAX_DETAIL),
    });
  }
  return out;
}
