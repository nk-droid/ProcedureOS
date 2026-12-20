import type { SourceDiff, SourceView } from '@procedureos/contracts';

/*
 * Whether a procedure version still follows the newest imported SOP. A version keeps the rules of
 * the page version it was written from; when a later import added a clause, or changed or removed
 * one the version cites, the runs on that version follow the older SOP. Advisory, like the clause
 * comparison itself: it says what changed, not whether the change matters.
 */

export type Snapshot = SourceView['snapshots'][number];

/** Newest first, by page version. */
export const byVersion = (snapshots: readonly Snapshot[]): readonly Snapshot[] =>
  snapshots.toSorted((a, b) => b.sourceVersion - a.sourceVersion);

/** Written after the snapshot was imported, so its author could have read that page version. */
export const writtenAfter = (
  version: { readonly createdAt: string },
  snapshot: Pick<Snapshot, 'retrievedAt'>,
): boolean => Date.parse(version.createdAt) > Date.parse(snapshot.retrievedAt);

/**
 * The snapshot a version was written from: the one its citations name, else the newest one
 * imported before the version was created, else the oldest.
 */
export function basisOf(
  version: { readonly createdAt: string },
  named: ReadonlySet<string>,
  snapshots: readonly Snapshot[],
): Snapshot | undefined {
  const ordered = byVersion(snapshots);
  return (
    ordered.find((snapshot) => named.has(snapshot.snapshotId)) ??
    ordered.find((snapshot) => writtenAfter(version, snapshot)) ??
    ordered.at(-1)
  );
}

/** Clause anchors by what happened to them, as they matter to one version. */
export type ClauseChanges = {
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly removed: readonly string[];
};

/**
 * What the diff means for a version that cites `cited`: every added clause (the version cannot
 * know it), and the changed and removed clauses it cites. `undefined` when nothing is left:
 * formatting and unrelated clauses do not make a version outdated.
 */
export function changesFor(
  cited: ReadonlySet<string>,
  diff: SourceDiff,
): ClauseChanges | undefined {
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const { kind, fromAnchor, toAnchor } of diff.entries) {
    if (kind === 'ADDED') {
      if (toAnchor !== undefined) added.push(toAnchor);
      continue;
    }
    if (fromAnchor === undefined || !cited.has(fromAnchor)) continue;
    if (kind === 'REMOVED') removed.push(fromAnchor);
    else if (kind === 'MODIFIED' || kind === 'MODIFIED_MOVED') changed.push(fromAnchor);
  }
  return added.length + changed.length + removed.length === 0
    ? undefined
    : { added, changed, removed };
}
