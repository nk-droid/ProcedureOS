import { CANONICAL_ENUMS, FactFieldValue } from '@procedureos/contracts';
import type { CoverageState, Instant, MappingResolutionState } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  FINDINGS,
  NOW,
  SCHEMA,
  SCOPE_IDS,
  evaluate,
  evidence,
  mismatch,
  record,
  scopeResolution,
  unresolved,
} from '../__tests__/fixtures/derivation.js';
import type { ResolvedScopeValue, SourceEvidence } from './deriver/types.js';
import { isFresh } from './gating.js';

/**
 * S05-AC-008 / S05-DR-106 (INV-05): for random adapter results, coverage, freshness and scope
 * states, no gated field is `false` (or a clear empty list) unless every source behind it is
 * complete, fresh, scope-resolved and free of unresolved records and unverifiable candidates;
 * and the fact is never `known` while a required source falls short.
 */

const DIMS = Object.keys(SCOPE_IDS);
const SOURCE_KEYS = [FINDINGS, ACTIONS] as const;

const scopeValue: fc.Arbitrary<ResolvedScopeValue | undefined> = fc
  .oneof(
    { weight: 6, arbitrary: fc.constant(null) },
    { weight: 2, arbitrary: fc.constant(mismatch('OTHER-1')) },
    {
      weight: 1,
      arbitrary: fc
        .constantFrom<MappingResolutionState>(
          'UNMAPPED',
          'AMBIGUOUS',
          'CANDIDATE_ONLY',
          'EXPIRED',
          'CONFLICT',
        )
        .map(unresolved),
    },
    { weight: 1, arbitrary: fc.constant(undefined) },
  )
  .map((v) => (v === null ? 'MATCH' : v)) as unknown as fc.Arbitrary<
  ResolvedScopeValue | undefined
>;

const arbitraryRecord = fc
  .record({
    id: fc.integer({ min: 1, max: 99 }),
    status: fc.constantFrom('OPEN', 'CLOSED', null),
    severity: fc.constantFrom('CRITICAL', 'MINOR', null),
    effectivenessRequired: fc.constantFrom(true, false, null),
    effectivenessStatus: fc.constantFrom('VERIFIED', 'PENDING', null),
    verified: fc.boolean(),
    provenance: fc.constantFrom('AUTHORITATIVE_SOURCE', 'UNVERIFIED_EXTERNAL' as const),
    scope: fc.tuple(...DIMS.map(() => scopeValue)),
  })
  .map(({ id, verified, provenance, scope, ...fields }) => {
    const overrides: Record<string, ResolvedScopeValue | undefined> = {};
    DIMS.forEach((dim, i) => {
      const v = scope[i] as ResolvedScopeValue | undefined | 'MATCH';
      if (v !== 'MATCH') overrides[dim] = v;
    });
    return record(id, fields, { scope: overrides, verified, provenance });
  });

const offsets = [-60_000, 0, 1, 60_000, 120_000];
const arbitrarySource = (sourceKey: string): fc.Arbitrary<SourceEvidence | null> =>
  fc.option(
    fc
      .record({
        coverage: fc.constantFrom<CoverageState>(...CANONICAL_ENUMS.CoverageState),
        freshness: fc.option(fc.constantFrom(...offsets), { nil: null }),
        unverifiable: fc.constantFrom(0, 0, 0, 1),
        records: fc.array(arbitraryRecord, { maxLength: 4 }),
      })
      .map(({ coverage, freshness, unverifiable, records }) =>
        evidence(sourceKey, records, {
          coverage,
          freshUntil:
            freshness === null
              ? null
              : (new Date(Date.parse(NOW) + freshness).toISOString() as Instant),
          unverifiableCandidates: unverifiable,
        }),
      ),
    { nil: null, freq: 8 },
  );

const arbitraryScope = fc
  .tuple(
    ...DIMS.map(() =>
      fc.constantFrom<MappingResolutionState>(
        'RESOLVED',
        'RESOLVED',
        'RESOLVED',
        'UNMAPPED',
        'AMBIGUOUS',
      ),
    ),
  )
  .map((states) =>
    scopeResolution(Object.fromEntries(DIMS.map((d, i) => [d, states[i] ?? 'RESOLVED']))),
  );

describe('negative-fact safety (S05-AC-008, S05-DR-106)', () => {
  it('never lets a false or a clear list stand without complete, fresh, resolved, clean sources', () => {
    fc.assert(
      fc.property(
        arbitrarySource(FINDINGS),
        arbitrarySource(ACTIONS),
        arbitraryScope,
        (a, b, scope) => {
          const sources = [a, b].filter((s): s is SourceEvidence => s !== null);
          const byKey = new Map(sources.map((s) => [s.sourceKey, s]));
          const result = evaluate(sources, { scope });
          const clean = (key: string) => {
            const s = byKey.get(key);
            return (
              s?.coverage === 'COMPLETE_WITHIN_DECLARED_SCOPE' &&
              isFresh(s.freshUntil, NOW) &&
              s.unverifiableCandidates === 0
            );
          };
          const cleanCoverage = (key: string) => {
            const s = byKey.get(key);
            return s?.coverage === 'COMPLETE_WITHIN_DECLARED_SCOPE' && isFresh(s.freshUntil, NOW);
          };
          const violations: string[] = [];
          for (const [name, field] of Object.entries(result.fields)) {
            if (!FactFieldValue.safeParse(field).success) violations.push(`${name}: invalid`);
            const spec = SCHEMA.fieldSources[name];
            if (!Array.isArray(spec)) continue;
            const clear =
              field.value === false || (Array.isArray(field.value) && field.value.length === 0);
            if (clear && !scope.resolved) violations.push(`${name}: clear with scope unresolved`);
            if (clear && !spec.every(clean)) violations.push(`${name}: clear with a short source`);
            const undecided = field.inclusion.some(
              (i) => i.filter !== 'FALSE' && i.outcome !== 'NOT_APPLICABLE',
            );
            if (clear && undecided) violations.push(`${name}: clear with an undecided record`);
            const established = field.inclusion.some(
              (i) => i.filter === 'TRUE' && i.outcome === 'APPLICABLE',
            );
            if (field.value === true && !established) violations.push(`${name}: true unsupported`);
          }
          const anyShort = !scope.resolved || SOURCE_KEYS.some((key) => !cleanCoverage(key));
          if (anyShort && result.state === 'known') violations.push('known with a short source');
          expect(violations).toEqual([]);
        },
      ),
      { numRuns: 1000 },
    );
  });
});
