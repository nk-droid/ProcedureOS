import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { conflictingRows, duplicateRow, intervalsOverlap } from './mapping-conflicts.js';
import type { ConflictRow } from './mapping-conflicts.js';

const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z` as Instant;
const row = (over: Partial<ConflictRow> = {}): ConflictRow => ({
  id: 'smp_01JF3Z8Q4M7N2P5R6S9T0V1W2X',
  canonicalId: 'SUP-ACME-SITE-01',
  mappingMethod: 'REVIEWED_MAPPING',
  validFrom: at(1),
  validUntil: null,
  ...over,
});

describe('intervalsOverlap', () => {
  it('treats intervals as half-open', () => {
    expect(intervalsOverlap(row({ validUntil: at(5) }), row({ validFrom: at(5) }))).toBe(false);
    expect(intervalsOverlap(row({ validUntil: at(6) }), row({ validFrom: at(5) }))).toBe(true);
    expect(intervalsOverlap(row(), row({ validFrom: at(20) }))).toBe(true);
  });
});

describe('conflictingRows', () => {
  const incoming = { canonicalId: 'SUP-ACME-SITE-02', validFrom: at(2), validUntil: null };

  it('names establishing rows of another canonical ID over an overlapping interval', () => {
    expect(conflictingRows(incoming, [row()])).toHaveLength(1);
    expect(conflictingRows(incoming, [row({ mappingMethod: 'STABLE_ID_EXACT' })])).toHaveLength(1);
  });

  it('ignores candidates, the same subject, and non-overlapping rows', () => {
    expect(conflictingRows(incoming, [row({ mappingMethod: 'UNREVIEWED_CANDIDATE' })])).toEqual([]);
    expect(conflictingRows(incoming, [row({ canonicalId: 'SUP-ACME-SITE-02' })])).toEqual([]);
    expect(conflictingRows(incoming, [row({ validUntil: at(2) })])).toEqual([]);
  });
});

describe('duplicateRow', () => {
  it('finds an establishing row of the same canonical ID, whatever its interval', () => {
    expect(
      duplicateRow({ canonicalId: 'SUP-ACME-SITE-01' }, [row({ validUntil: at(2) })]),
    ).toBeDefined();
    expect(
      duplicateRow({ canonicalId: 'SUP-ACME-SITE-01' }, [
        row({ mappingMethod: 'UNREVIEWED_CANDIDATE' }),
      ]),
    ).toBeUndefined();
  });
});
