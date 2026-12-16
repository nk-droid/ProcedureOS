import type { AdapterRecord, CanonicalKey, CoverageState } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeCoverage, displayCoverage } from './coverage.js';
import type { CoverageInput } from './coverage.js';

/** T05-011: the coverage table (S05-AC-007) and the display mapping (S05-AC-043). */

type Result = NonNullable<CoverageInput['result']>;

const RECORD: AdapterRecord = {
  objectKey: 'jira:issue:10042' as CanonicalKey,
  version: '3',
  objectType: 'JIRA_ISSUE',
  fields: {},
  scopeValues: {},
  links: [],
};

const ok = (
  over: Partial<Result> = {},
  completeness: Partial<Result['completeness']> = {},
  access: Partial<Result['access']> = {},
): Result => ({
  outcome: 'OK',
  records: [],
  unsupportedFields: [],
  ...over,
  completeness: {
    assertedComplete: true,
    pagesFetched: 1,
    recordsReturned: 0,
    truncated: false,
    paginationConsistent: true,
    ...completeness,
  },
  access: { permissionLimited: 'NO', issueSecurity: 'NONE_CONFIRMED', ...access },
});

const input = (over: Partial<CoverageInput> = {}): CoverageInput => ({
  principalApproved: true,
  scope: { state: 'RESOLVED' },
  adapter: { kind: 'AUTHORITATIVE', supportsCompletenessAssertion: true },
  result: ok(),
  verification: { unverifiable: 0, limitExceeded: false },
  ...over,
});

const TABLE: readonly (readonly [string, CoverageInput, CoverageState, readonly string[]])[] = [
  ['an asserted complete result', input(), 'COMPLETE_WITHIN_DECLARED_SCOPE', []],
  [
    'an unapproved background source',
    input({ principalApproved: false, result: null }),
    'UNKNOWN',
    ['PRINCIPAL_NOT_APPROVED'],
  ],
  ['an ambiguous scope', input({ scope: { state: 'AMBIGUOUS' } }), 'UNKNOWN', ['SCOPE_AMBIGUOUS']],
  ['an unmapped scope', input({ scope: { state: 'UNMAPPED' } }), 'UNKNOWN', ['SCOPE_UNMAPPED']],
  ['an expired scope', input({ scope: { state: 'EXPIRED' } }), 'UNKNOWN', ['SCOPE_EXPIRED']],
  [
    'a candidate-only scope',
    input({ scope: { state: 'CANDIDATE_ONLY' } }),
    'UNKNOWN',
    ['SCOPE_CANDIDATE_ONLY'],
  ],
  [
    'a conflicted scope',
    input({ scope: { state: 'CONFLICT' } }),
    'UNKNOWN',
    ['SCOPE_UNRESOLVED:CONFLICT'],
  ],
  [
    'a scope unmapped for the source',
    input({ scope: { state: 'RESOLVED', unmappedForSource: true }, result: null }),
    'UNKNOWN',
    ['SCOPE_UNMAPPED_FOR_SOURCE', 'COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'a source never queried',
    input({ result: null }),
    'UNKNOWN',
    ['SOURCE_UNKNOWN', 'COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'a denied search',
    input({ result: ok({ outcome: 'DENIED' }) }),
    'ACCESS_LIMITED',
    ['SOURCE_ACCESS_LIMITED'],
  ],
  [
    'a missing Browse permission',
    input({ result: ok({}, {}, { permissionLimited: 'YES' }) }),
    'ACCESS_LIMITED',
    ['SOURCE_ACCESS_LIMITED'],
  ],
  [
    'an unsupported source',
    input({ result: ok({ outcome: 'UNSUPPORTED_SOURCE' }) }),
    'UNSUPPORTED',
    ['SOURCE_UNSUPPORTED'],
  ],
  [
    'a missing field',
    input({ result: ok({ unsupportedFields: ['severity'] }) }),
    'UNSUPPORTED',
    ['SOURCE_UNSUPPORTED'],
  ],
  [
    'an outage',
    input({ result: ok({ outcome: 'UNAVAILABLE' }) }),
    'UNAVAILABLE',
    ['SOURCE_UNAVAILABLE'],
  ],
  [
    'a timeout before any record',
    input({ result: ok({ outcome: 'TIMEOUT' }) }),
    'UNAVAILABLE',
    ['SOURCE_UNAVAILABLE'],
  ],
  [
    'a timeout after some records',
    input({ result: ok({ outcome: 'TIMEOUT', records: [RECORD] }) }),
    'PARTIAL',
    ['SOURCE_PARTIAL:DEADLINE'],
  ],
  ['an error', input({ result: ok({ outcome: 'ERROR' }) }), 'UNAVAILABLE', ['SOURCE_UNAVAILABLE']],
  [
    'a truncated result',
    input({
      result: ok({}, { truncated: true, truncationReason: 'MAX_RECORDS', assertedComplete: false }),
    }),
    'PARTIAL',
    ['SOURCE_PARTIAL:MAX_RECORDS', 'COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'a PARTIAL outcome',
    input({ result: ok({ outcome: 'PARTIAL' }) }),
    'PARTIAL',
    ['SOURCE_PARTIAL'],
  ],
  [
    'inconsistent pagination',
    input({ result: ok({}, { paginationConsistent: false }) }),
    'PARTIAL',
    ['INCONSISTENT_PAGINATION'],
  ],
  [
    'unverified issue security',
    input({ result: ok({}, {}, { issueSecurity: 'UNVERIFIED' }) }),
    'UNKNOWN',
    ['ISSUE_SECURITY_UNVERIFIED'],
  ],
  [
    'undeterminable permissions',
    input({ result: ok({}, {}, { permissionLimited: 'UNDETERMINABLE' }) }),
    'UNKNOWN',
    ['ISSUE_SECURITY_UNVERIFIED'],
  ],
  [
    'unverifiable candidates',
    input({ verification: { unverifiable: 2, limitExceeded: false } }),
    'UNKNOWN',
    ['CANDIDATE_UNVERIFIABLE'],
  ],
  [
    'the candidate limit',
    input({ verification: { unverifiable: 0, limitExceeded: true } }),
    'PARTIAL',
    ['CANDIDATE_LIMIT'],
  ],
  [
    'a DISCOVERY adapter',
    input({ adapter: { kind: 'DISCOVERY', supportsCompletenessAssertion: false } }),
    'UNKNOWN',
    ['COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'an adapter that cannot assert completeness',
    input({ adapter: { kind: 'AUTHORITATIVE', supportsCompletenessAssertion: false } }),
    'UNKNOWN',
    ['COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'completeness not asserted',
    input({ result: ok({}, { assertedComplete: false }) }),
    'UNKNOWN',
    ['COMPLETENESS_NOT_ASSERTED'],
  ],
  [
    'access limited with unverified security',
    input({ result: ok({}, {}, { permissionLimited: 'YES', issueSecurity: 'UNVERIFIED' }) }),
    'UNKNOWN',
    ['SOURCE_ACCESS_LIMITED', 'ISSUE_SECURITY_UNVERIFIED'],
  ],
  [
    'access limited and partial',
    input({ result: ok({ outcome: 'PARTIAL' }, {}, { permissionLimited: 'YES' }) }),
    'ACCESS_LIMITED',
    ['SOURCE_ACCESS_LIMITED', 'SOURCE_PARTIAL'],
  ],
  [
    'unsupported and unavailable',
    input({ result: ok({ outcome: 'UNAVAILABLE', unsupportedFields: ['severity'] }) }),
    'UNSUPPORTED',
    ['SOURCE_UNSUPPORTED', 'SOURCE_UNAVAILABLE'],
  ],
];

describe('computeCoverage (design §5.2, S05-AC-007)', () => {
  it('covers at least twenty rows', () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(20);
  });

  it.each(TABLE)('%s', (_name, given, coverage, reasons) => {
    expect(computeCoverage(given)).toEqual({ coverage, reasons });
  });

  it('never lets a DISCOVERY adapter yield COMPLETE (S05-DR-096)', () => {
    const arbitraryResult = fc.record({
      outcome: fc.constantFrom(
        'OK',
        'PARTIAL',
        'DENIED',
        'UNAVAILABLE',
        'TIMEOUT',
        'ERROR',
        'UNSUPPORTED_SOURCE',
      ),
      records: fc.constantFrom([], [RECORD]),
      unsupportedFields: fc.constantFrom([], ['severity']),
      completeness: fc.record({
        assertedComplete: fc.boolean(),
        pagesFetched: fc.nat(10),
        recordsReturned: fc.nat(10),
        truncated: fc.constant(false),
        paginationConsistent: fc.boolean(),
      }),
      access: fc.record({
        permissionLimited: fc.constantFrom('YES', 'NO', 'UNDETERMINABLE'),
        issueSecurity: fc.constantFrom('NONE_CONFIRMED', 'ATTESTED', 'UNVERIFIED', 'N/A'),
      }),
    }) as fc.Arbitrary<Result>;
    fc.assert(
      fc.property(arbitraryResult, fc.boolean(), (result, supports) => {
        const outcome = computeCoverage(
          input({
            adapter: { kind: 'DISCOVERY', supportsCompletenessAssertion: supports },
            result,
          }),
        );
        expect(outcome.coverage).not.toBe('COMPLETE_WITHIN_DECLARED_SCOPE');
      }),
      { numRuns: 300 },
    );
  });
});

describe('displayCoverage (S05-DR-097, S05-AC-043)', () => {
  it('shows the evaluator access limits and outages as they are', () => {
    const denied = computeCoverage(input({ result: ok({}, {}, { permissionLimited: 'YES' }) }));
    const outage = computeCoverage(input({ result: ok({ outcome: 'UNAVAILABLE' }) }));
    expect(displayCoverage(denied.coverage, denied.reasons, true)).toBe('ACCESS_LIMITED');
    expect(displayCoverage(outage.coverage, outage.reasons, true)).toBe('UNAVAILABLE');
  });

  it('shows candidate and issue-security unknowns as the generic INCOMPLETE', () => {
    for (const given of [
      input({ verification: { unverifiable: 1, limitExceeded: false } }),
      input({ result: ok({}, {}, { issueSecurity: 'UNVERIFIED' }) }),
    ]) {
      const { coverage, reasons } = computeCoverage(given);
      expect(displayCoverage(coverage, reasons, true)).toBe('INCOMPLETE');
    }
    expect(displayCoverage('UNKNOWN', ['SCOPE_UNMAPPED'], true)).toBe('UNKNOWN');
  });

  it('shows other viewers only complete or INCOMPLETE', () => {
    expect(displayCoverage('ACCESS_LIMITED', ['SOURCE_ACCESS_LIMITED'], false)).toBe('INCOMPLETE');
    expect(displayCoverage('COMPLETE_WITHIN_DECLARED_SCOPE', [], false)).toBe(
      'COMPLETE_WITHIN_DECLARED_SCOPE',
    );
  });
});
