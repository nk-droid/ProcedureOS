import { SubjectResolutionResult } from '@procedureos/contracts';
import type { Instant, SmpId } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { externalValuesOf, resolveRows, validAt } from './resolution.js';
import type { ResolutionRow } from './resolution.js';

/** T05-008: resolution states (S05-DR-051 – -057). */

const at = (iso: string) => iso as Instant;
const DEC_10 = at('2026-12-10T00:00:00.000Z');
const DEC_15 = at('2026-12-15T00:00:00.000Z');
const DEC_20 = at('2026-12-20T00:00:00.000Z');
let n = 0;

const row = (overrides: Partial<ResolutionRow> = {}): ResolutionRow => {
  n += 1;
  return {
    id: `smp_01JF3Z8Q4M7N2P5R6S9T0V${String(n).padStart(4, '0')}` as SmpId,
    version: 1,
    canonicalId: 'SUP-ACME-SITE-01',
    externalValueNorm: 'SUP-ACME-SITE-01',
    mappingMethod: 'REVIEWED_MAPPING',
    suggestedBy: null,
    validFrom: DEC_10,
    validUntil: null,
    conflictStatus: 'NONE',
    ...overrides,
  };
};
const candidate = (overrides: Partial<ResolutionRow> = {}) =>
  row({ mappingMethod: 'UNREVIEWED_CANDIDATE', suggestedBy: 'FUZZY_MATCH', ...overrides });

describe('resolveRows', () => {
  it('resolves one establishing mapping and reports it with its version (S05-AC-003)', () => {
    const reviewed = row({ canonicalId: 'BRK-17/C', version: 2 });
    expect(resolveRows([reviewed], DEC_15)).toEqual({
      state: 'RESOLVED',
      canonicalIds: ['BRK-17/C'],
      mappings: [{ id: reviewed.id, version: 2, method: 'REVIEWED_MAPPING', validFrom: DEC_10 }],
      candidates: [],
    });
  });

  it('never resolves through candidates (S05-AC-003, S05-DR-051)', () => {
    const fuzzy = candidate({ canonicalId: 'BRK-17' });
    expect(resolveRows([fuzzy], DEC_15)).toEqual({
      state: 'CANDIDATE_ONLY',
      canonicalIds: [],
      mappings: [],
      candidates: [{ id: fuzzy.id, canonicalId: 'BRK-17', suggestedBy: 'FUZZY_MATCH' }],
    });
    const result = resolveRows([fuzzy, row()], DEC_15);
    expect(result.state).toBe('RESOLVED');
    expect(result.canonicalIds).toEqual(['SUP-ACME-SITE-01']);
  });

  it('is AMBIGUOUS for two subjects of one value (S05-AC-004)', () => {
    const a = row({ conflictStatus: 'CONFLICT_DETECTED' });
    const b = row({ canonicalId: 'SUP-ACME-SITE-02', conflictStatus: 'CONFLICT_DETECTED' });
    const result = resolveRows([b, a], DEC_15);
    expect(result.state).toBe('AMBIGUOUS');
    expect(result.canonicalIds).toEqual(['SUP-ACME-SITE-01', 'SUP-ACME-SITE-02']);
    expect(result.mappings.map((m) => m.id)).toEqual([a.id, b.id]);
  });

  it('is CONFLICT when a flagged mapping is the only one left', () => {
    expect(resolveRows([row({ conflictStatus: 'CONFLICT_DETECTED' })], DEC_15).state).toBe(
      'CONFLICT',
    );
    expect(resolveRows([row({ conflictStatus: 'CONFLICT_RESOLVED' })], DEC_15).state).toBe(
      'RESOLVED',
    );
  });

  it('is EXPIRED at the end of a half-open interval (S05-AC-006)', () => {
    const ended = row({ validUntil: DEC_20 });
    expect(resolveRows([ended], at('2026-12-19T23:59:59.999Z')).state).toBe('RESOLVED');
    const result = resolveRows([ended], DEC_20);
    expect(result.state).toBe('EXPIRED');
    expect(result.mappings).toEqual([
      {
        id: ended.id,
        version: 1,
        method: 'REVIEWED_MAPPING',
        validFrom: DEC_10,
        validUntil: DEC_20,
      },
    ]);
  });

  it('is UNMAPPED without rows or before a mapping begins', () => {
    expect(resolveRows([], DEC_15).state).toBe('UNMAPPED');
    expect(resolveRows([row({ validFrom: DEC_20 })], DEC_15).state).toBe('UNMAPPED');
  });

  it('takes a stable-ID value as its own canonical ID (S05-DR-052)', () => {
    expect(resolveRows([], DEC_15, { stableIdValue: 'SUP-ACME-SITE-01' })).toMatchObject({
      state: 'RESOLVED',
      canonicalIds: ['SUP-ACME-SITE-01'],
    });
    expect(
      resolveRows([row({ canonicalId: 'SUP-OTHER' })], DEC_15, {
        stableIdValue: 'SUP-ACME-SITE-01',
      }).state,
    ).toBe('AMBIGUOUS');
    expect(resolveRows([], DEC_15, { stableIdValue: 'Acme site 1' }).state).toBe('UNMAPPED');
  });

  it('always yields a valid result whose state matches its canonical IDs', () => {
    const instant = fc
      .integer({ min: Date.parse(DEC_10), max: Date.parse(DEC_20) })
      .map((ms) => new Date(ms).toISOString() as Instant);
    const arbitraryRow = fc
      .record({
        canonicalId: fc.constantFrom('SUP-1', 'SUP-2'),
        mappingMethod: fc.constantFrom(
          'STABLE_ID_EXACT' as const,
          'REVIEWED_MAPPING' as const,
          'UNREVIEWED_CANDIDATE' as const,
        ),
        validFrom: instant,
        span: fc.option(fc.integer({ min: 1, max: 10 * 86_400_000 }), { nil: null }),
        flagged: fc.boolean(),
      })
      .map(({ span, flagged, validFrom, ...rest }) =>
        row({
          ...rest,
          validFrom,
          validUntil:
            span === null
              ? null
              : (new Date(Date.parse(validFrom) + span).toISOString() as Instant),
          conflictStatus: flagged ? 'CONFLICT_DETECTED' : 'NONE',
        }),
      );
    fc.assert(
      fc.property(fc.array(arbitraryRow, { maxLength: 6 }), instant, (rows, t) => {
        const result = resolveRows(rows, t);
        expect(SubjectResolutionResult.safeParse(result).success).toBe(true);
        const valid = rows.filter(
          (r) => r.mappingMethod !== 'UNREVIEWED_CANDIDATE' && validAt(r, t),
        );
        expect(result.canonicalIds).toEqual([...new Set(valid.map((r) => r.canonicalId))].sort());
        const n = result.canonicalIds.length;
        const expectedCount =
          result.state === 'RESOLVED' || result.state === 'CONFLICT'
            ? n === 1
            : result.state === 'AMBIGUOUS'
              ? n > 1
              : n === 0;
        expect(expectedCount).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});

describe('externalValuesOf', () => {
  it('lists the values of mappings in force and the stable ID', () => {
    const a = row({ externalValueNorm: 'ACME-01' });
    const ended = row({ externalValueNorm: 'ACME-OLD', validUntil: DEC_15 });
    expect(externalValuesOf([a, ended, candidate({ externalValueNorm: 'Acme' })], DEC_15)).toEqual({
      values: ['ACME-01'],
      mappingIds: [a.id],
      state: 'RESOLVED',
    });
    expect(externalValuesOf([ended], DEC_15)).toEqual({
      values: [],
      mappingIds: [],
      state: 'EXPIRED',
    });
    expect(externalValuesOf([], DEC_15, { stableId: 'SUP-ACME-SITE-01' })).toEqual({
      values: ['SUP-ACME-SITE-01'],
      mappingIds: [],
      state: 'RESOLVED',
    });
  });
});
