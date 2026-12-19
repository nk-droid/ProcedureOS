/**
 * Which parts of a compiled procedure cite a clause, read from the IR's `provenance[]` (the same
 * record the web app's clause list inverts). The IR is the compiler's: an entry without the
 * expected shape is skipped, never guessed at.
 */

export type Citation = {
  /** The compiler's element kind: `rule`, `obligation`, `evidence`, `role`, `node`, `field` … */
  readonly kind: string;
  /** The element's own key, e.g. `containment` or `complianceReviewer`. */
  readonly element: string;
  readonly anchor: string;
  /** The SOP snapshot the citation was compiled against; null when the author pinned none. */
  readonly snapshotId: string | null;
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `/roles/complianceReviewer` is `complianceReviewer`; a bare ID is itself. */
const elementKey = (id: string): string =>
  id
    .split('/')
    .filter((part) => part !== '')
    .at(-1) ?? id;

export function citationsOf(ir: Readonly<Record<string, unknown>>): Citation[] {
  const entries = ir['provenance'];
  if (!Array.isArray(entries)) return [];
  return (entries as unknown[]).flatMap((entry) => {
    if (!isRecord(entry) || !isRecord(entry['target']) || !Array.isArray(entry['clauses'])) {
      return [];
    }
    const { kind, id } = entry['target'];
    if (typeof kind !== 'string' || typeof id !== 'string') return [];
    return (entry['clauses'] as unknown[]).flatMap((clause): Citation[] => {
      if (!isRecord(clause) || typeof clause['anchor'] !== 'string') return [];
      const snapshotId = typeof clause['snapshotId'] === 'string' ? clause['snapshotId'] : null;
      return [{ kind, element: elementKey(id), anchor: clause['anchor'], snapshotId }];
    });
  });
}
