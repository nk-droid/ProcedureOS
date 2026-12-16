import { isEstablishingMethod } from '@procedureos/contracts';
import type { Instant, MappingMethod, SmpId } from '@procedureos/contracts';

/** The parts of a mapping row conflict detection reads. */
export type ConflictRow = {
  readonly id: SmpId;
  readonly canonicalId: string;
  readonly mappingMethod: MappingMethod;
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
};

const FOREVER = Number.POSITIVE_INFINITY;
const endOf = (row: Pick<ConflictRow, 'validUntil'>) =>
  row.validUntil === null ? FOREVER : Date.parse(row.validUntil);

/** Whether two half-open intervals `[from, until)` share an instant (S05-DR-057). */
export function intervalsOverlap(
  a: Pick<ConflictRow, 'validFrom' | 'validUntil'>,
  b: Pick<ConflictRow, 'validFrom' | 'validUntil'>,
): boolean {
  return Date.parse(a.validFrom) < endOf(b) && Date.parse(b.validFrom) < endOf(a);
}

/**
 * The establishing rows in force for the same external value that name another canonical ID over
 * an overlapping interval (S05-DR-054). `rows` are the `ACTIVE` rows of that value; candidates
 * never conflict because they never establish (S05-DR-051).
 */
export function conflictingRows(
  incoming: Pick<ConflictRow, 'canonicalId' | 'validFrom' | 'validUntil'>,
  rows: readonly ConflictRow[],
): readonly ConflictRow[] {
  return rows.filter(
    (row) =>
      isEstablishingMethod(row.mappingMethod) &&
      row.canonicalId !== incoming.canonicalId &&
      intervalsOverlap(incoming, row),
  );
}

/**
 * An establishing row in force that already names this canonical ID: one per value and subject
 * (`ux_smp_active_exact`), whatever its interval.
 */
export function duplicateRow(
  incoming: Pick<ConflictRow, 'canonicalId'>,
  rows: readonly ConflictRow[],
): ConflictRow | undefined {
  return rows.find(
    (row) => isEstablishingMethod(row.mappingMethod) && row.canonicalId === incoming.canonicalId,
  );
}
