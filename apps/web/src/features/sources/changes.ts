import type { ClauseDiffKind, SourceDiff, SourceDiffEntry } from '@procedureos/contracts';

/*
 * What the Sources screen says about a clause diff (S04 `diffSourceSnapshots`). The diff is
 * advisory: it lists what changed on the page, not whether the change matters.
 */

/** The kinds a procedure that cites the old clause is affected by. */
export const AFFECTING_KINDS: readonly ClauseDiffKind[] = [
  'MODIFIED',
  'MODIFIED_MOVED',
  'EDITORIAL',
  'REMOVED',
];

/** A clause as people know it: its explicit ID (`id:SQ-4.5` → `SQ-4.5`), else its anchor. */
export const clauseLabel = (anchor: string): string =>
  anchor.startsWith('id:') ? anchor.slice(3) : anchor;

/** The anchors, in the older snapshot, of clauses that a procedure citing them is affected by. */
export function changedAnchors(diff: SourceDiff): ReadonlySet<string> {
  const anchors = new Set<string>();
  for (const entry of diff.entries) {
    if (AFFECTING_KINDS.includes(entry.kind) && entry.fromAnchor !== undefined) {
      anchors.add(entry.fromAnchor);
    }
  }
  return anchors;
}

export type DiffCounts = {
  readonly added: number;
  readonly changed: number;
  readonly formatOnly: number;
  readonly removed: number;
  readonly unchanged: number;
};

export function diffCounts(diff: SourceDiff): DiffCounts {
  // A kind with no clauses may be left out of the summary; it counts as zero.
  const summary: Partial<Record<ClauseDiffKind, number>> = diff.summary;
  const n = (kind: ClauseDiffKind): number => summary[kind] ?? 0;
  return {
    added: n('ADDED'),
    changed: n('MODIFIED') + n('MODIFIED_MOVED'),
    formatOnly: n('EDITORIAL'),
    removed: n('REMOVED'),
    unchanged: n('UNCHANGED'),
  };
}

/** The anchor to show for an entry: the new clause's, else the removed one's. */
export const entryAnchor = (entry: SourceDiffEntry): string =>
  entry.toAnchor ?? entry.fromAnchor ?? entry.lineageKey;
