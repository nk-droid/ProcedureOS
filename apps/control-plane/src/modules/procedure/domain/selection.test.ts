import type { ApplicabilityCondition, Instant } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { covers, matchApplicability, overlaps } from './applicability.js';
import { governingVersion } from './selection.js';
import type { SelectableVersion } from './selection.js';

const ALL: ApplicabilityCondition = { kind: 'ALL_SCOPES' };
const plant = (...anyOf: string[]): ApplicabilityCondition => ({
  kind: 'DIMENSIONS',
  constraints: [{ dimension: 'plant', anyOf }],
});
const at = (iso: string) => iso as Instant;
const v = (
  id: string,
  state: string,
  from: string,
  over: Partial<SelectableVersion> = {},
): SelectableVersion => ({
  id,
  state,
  semverSort: [1, 0, 0],
  effectiveFrom: new Date(from),
  effectiveUntil: null,
  applicability: ALL,
  ...over,
});
const scope: { dimensions: Record<string, string> } = { dimensions: { plant: 'p1' } };

describe('applicability', () => {
  it('matches, misses and reports a missing dimension', () => {
    expect(matchApplicability(ALL, scope)).toBe('MATCH');
    expect(matchApplicability(plant('p1', 'p2'), scope)).toBe('MATCH');
    expect(matchApplicability(plant('p2'), scope)).toBe('NO_MATCH');
    expect(matchApplicability(plant('p1'), { dimensions: {} })).toBe('DIMENSION_MISSING');
  });
  it('overlaps and covers', () => {
    expect(overlaps(ALL, plant('a'))).toBe(true);
    expect(overlaps(plant('a'), plant('b'))).toBe(false);
    expect(overlaps(plant('a', 'b'), plant('b'))).toBe(true);
    expect(covers(ALL, plant('a'))).toBe(true);
    expect(covers(plant('a'), ALL)).toBe(false);
    expect(covers(plant('a', 'b'), plant('a'))).toBe(true);
    expect(covers(plant('a'), plant('a', 'b'))).toBe(false);
  });
});

describe('governingVersion (S09-AC-016, 017, 018)', () => {
  const v1 = v('pv_1', 'SUPERSEDED', '2026-01-01T00:00:00.000Z');
  const v2 = v('pv_2', 'PUBLISHED', '2026-06-01T00:00:00.000Z', { semverSort: [1, 1, 0] });

  it('switches at effective_from, to the second', () => {
    const before = governingVersion([v1, v2], scope, at('2026-05-31T23:59:59.000Z'));
    const exact = governingVersion([v1, v2], scope, at('2026-06-01T00:00:00.000Z'));
    expect(before).toMatchObject({ outcome: 'GOVERNING', version: { id: 'pv_1' } });
    expect(exact).toMatchObject({ outcome: 'GOVERNING', version: { id: 'pv_2' } });
  });
  it('has no fallback when the governing version is suspended, retired or expired', () => {
    const t = at('2026-07-01T00:00:00.000Z');
    const reasonOf = (state: string, extra: Partial<SelectableVersion> = {}) => {
      const r = governingVersion([v1, { ...v2, state, ...extra }], scope, t);
      return r.outcome === 'NO_ELIGIBLE_VERSION' ? r.reasons[0]?.code : r.outcome;
    };
    expect(reasonOf('SUSPENDED')).toBe('GOVERNING_VERSION_SUSPENDED');
    expect(reasonOf('RETIRED')).toBe('GOVERNING_VERSION_RETIRED');
    expect(reasonOf('PUBLISHED', { effectiveUntil: new Date('2026-06-30T00:00:00.000Z') })).toBe(
      'GOVERNING_VERSION_EXPIRED',
    );
  });
  it('reports not yet effective, no match, a missing dimension and nothing published', () => {
    const code = (versions: SelectableVersion[], s = scope, t = '2026-02-01T00:00:00.000Z') => {
      const r = governingVersion(versions, s, at(t));
      return r.outcome === 'NO_ELIGIBLE_VERSION' ? r.reasons.map((x) => x.code) : [r.outcome];
    };
    expect(code([v2], scope, '2026-01-01T00:00:00.000Z')).toEqual(['NOT_YET_EFFECTIVE']);
    expect(
      code([v('a', 'PUBLISHED', '2026-01-01T00:00:00.000Z', { applicability: plant('x') })]),
    ).toEqual(['APPLICABILITY_NOT_MATCHED']);
    expect(
      code([v('a', 'PUBLISHED', '2026-01-01T00:00:00.000Z', { applicability: plant('p1') })], {
        dimensions: {},
      }),
    ).toEqual(['SCOPE_DIMENSION_MISSING']);
    expect(code([v('a', 'IN_REVIEW', '2026-01-01T00:00:00.000Z')])).toEqual([
      'NO_PUBLISHED_VERSION',
    ]);
  });
  it('is monotonic in time for a fixed set: the governing effective_from never decreases', () => {
    const set = [v1, v2, v('pv_3', 'PUBLISHED', '2026-09-01T00:00:00.000Z')];
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1e10 }), fc.integer({ min: 0, max: 1e10 }), (a, b) => {
        const t1 = new Date(Date.parse('2025-12-01T00:00:00.000Z') + Math.min(a, b) * 1);
        const t2 = new Date(Date.parse('2025-12-01T00:00:00.000Z') + Math.max(a, b) * 1);
        const from = (t: Date) => {
          const r = governingVersion(set, scope, t.toISOString() as Instant);
          return r.outcome === 'GOVERNING' ? r.version.effectiveFrom.getTime() : -1;
        };
        expect(from(t2)).toBeGreaterThanOrEqual(from(t1));
      }),
    );
  });
});
