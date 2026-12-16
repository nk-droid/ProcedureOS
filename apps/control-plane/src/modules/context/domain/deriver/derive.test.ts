import { describe, expect, it, vi } from 'vitest';
import {
  ACTIONS,
  FINDINGS,
  FRESH_UNTIL,
  NOW,
  SNAPSHOT_ID,
  action,
  closedFinding,
  evaluate,
  evidence,
  mismatch,
  openFinding,
  record,
  scopeResolution,
  unresolved,
} from '../../__tests__/fixtures/derivation.js';
import { snapshotState } from '../state.js';
import { applicabilityOf } from './derive.js';
import { evaluatePredicate } from './predicate.js';

/**
 * T05-012: the declarative deriver, gating and the state fold over the SRS §8.5 schema and the
 * reference profile (S05-AC-008 – -010 derivation parts, S05-AC-024 unit part).
 */

const BOOLEANS = [
  'applicableUnresolvedFinding',
  'requiredEffectivenessUnverified',
  'nonWaivableBlocker',
] as const;

describe('evaluatePredicate (Kleene)', () => {
  const fields = { status: 'OPEN', severity: null, required: true };
  it.each([
    [{ field: 'status', op: 'EQ', value: 'OPEN' }, 'TRUE'],
    [{ field: 'status', op: 'NOT_IN', value: ['CLOSED'] }, 'TRUE'],
    [{ field: 'severity', op: 'IN', value: ['CRITICAL'] }, 'UNKNOWN'],
    [{ field: 'severity', op: 'IS_NULL' }, 'TRUE'],
    [{ field: 'missing', op: 'EQ', value: 'x' }, 'UNKNOWN'],
    [{ not: { field: 'severity', op: 'EQ', value: 'MINOR' } }, 'UNKNOWN'],
    [
      {
        all: [
          { field: 'status', op: 'EQ', value: 'CLOSED' },
          { field: 'severity', op: 'EQ', value: 'X' },
        ],
      },
      'FALSE',
    ],
    [
      {
        any: [
          { field: 'required', op: 'IS_TRUE' },
          { field: 'severity', op: 'EQ', value: 'X' },
        ],
      },
      'TRUE',
    ],
    [
      {
        all: [
          { field: 'required', op: 'IS_TRUE' },
          { field: 'severity', op: 'NEQ', value: 'X' },
        ],
      },
      'UNKNOWN',
    ],
  ] as const)('%j is %s', (predicate, expected) => {
    expect(evaluatePredicate(predicate, fields)).toBe(expected);
  });
});

describe('F-NORMAL and F-ADVERSE', () => {
  it('derives a known clear context from complete, fresh, resolved sources (F-NORMAL)', () => {
    const nearMiss = record(
      11,
      {
        status: 'OPEN',
        severity: 'CRITICAL',
        effectivenessRequired: null,
        effectivenessStatus: null,
      },
      {
        scope: { supplierSite: mismatch('ACME-OTHER') },
      },
    );
    const result = evaluate([
      evidence(FINDINGS, [closedFinding(10), nearMiss]),
      evidence(ACTIONS, [action(20, 'VERIFIED')]),
    ]);
    expect(result.state).toBe('known');
    for (const field of BOOLEANS) expect(result.fields[field]?.value).toBe(false);
    expect(result.fields['sourceFindingIds']?.value).toEqual([]);
    expect(result.fields['scopeResolved']?.value).toBe(true);
    expect(result.fields['snapshotId']).toMatchObject({ value: SNAPSHOT_ID, valueState: 'SYSTEM' });
    expect(result.fields['scopeVersion']?.value).toBe('qsc_01KCN0000000000000000000QS');
    expect(result.fields['state']).toMatchObject({ value: 'known', valueState: 'SYSTEM' });
    // CPR-02 near miss: excluded with the dimension that did not match (S05-AC-024).
    expect(result.fields['applicableUnresolvedFinding']?.inclusion).toContainEqual({
      objectKey: 'jira:issue:11',
      outcome: 'NOT_APPLICABLE',
      filter: 'TRUE',
      reasons: ['SCOPE_DIMENSION_MISMATCH:supplierSite'],
    });
  });

  it('derives every adverse fact from applicable verified records (F-ADVERSE)', () => {
    const result = evaluate([
      evidence(FINDINGS, [openFinding(12, 'CRITICAL'), openFinding(13)]),
      evidence(ACTIONS, [action(21, 'PENDING')]),
    ]);
    expect(result.state).toBe('known');
    for (const field of BOOLEANS) expect(result.fields[field]?.value).toBe(true);
    expect(result.fields['sourceFindingIds']?.value).toEqual([
      'jira:issue:12',
      'jira:issue:13',
      'jira:issue:21',
    ]);
    expect(result.fields['nonWaivableBlocker']?.sourceRefs.map((r) => r.objectKey)).toEqual([
      'jira:issue:12',
    ]);
  });

  it('allows false for zero records under complete coverage', () => {
    const result = evaluate([evidence(FINDINGS, []), evidence(ACTIONS, [])]);
    expect(result.state).toBe('known');
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: false,
      sourceRefs: [expect.objectContaining({ objectKey: 'none', reason: 'NO_RECORDS' })],
    });
  });
});

describe('unknown, conflict and stale', () => {
  it('keeps an unmapped domain value unknown, never false', () => {
    const unmapped = record(14, {
      status: null,
      severity: null,
      effectivenessRequired: null,
      effectivenessStatus: null,
    });
    const result = evaluate([evidence(FINDINGS, [unmapped]), evidence(ACTIONS, [])]);
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      valueState: 'NULL_UNKNOWN',
    });
    expect(result.fields['applicableUnresolvedFinding']?.reasons).toContain(
      'DOMAIN_VALUE_UNMAPPED:qualityFindingRegister',
    );
    expect(result.state).toBe('unknown');
  });

  it('marks a record ambiguous on one dimension as a conflict (S05-DR-101)', () => {
    const ambiguous = record(
      15,
      { status: 'OPEN', severity: 'MINOR', effectivenessRequired: null, effectivenessStatus: null },
      {
        scope: { receivingPlant: unresolved('AMBIGUOUS') },
      },
    );
    const result = evaluate([evidence(FINDINGS, [ambiguous]), evidence(ACTIONS, [])]);
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      valueState: 'NULL_CONFLICT',
      reasons: ['FIELD_CONFLICT:qualityFindingRegister'],
    });
    expect(result.state).toBe('conflict');
  });

  it('suppresses a false under partial coverage and records every reason (S05-DR-103, -104)', () => {
    const onSuppressed = vi.fn();
    const result = evaluate(
      [
        evidence(FINDINGS, [], {
          coverage: 'PARTIAL',
          reasons: ['SOURCE_PARTIAL:MAX_RECORDS'],
        }),
        evidence(ACTIONS, []),
      ],
      { onSuppressed },
    );
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      valueState: 'NULL_UNKNOWN',
      reasons: ['NEGATIVE_SUPPRESSED:SOURCE_PARTIAL:qualityFindingRegister'],
    });
    expect(onSuppressed).toHaveBeenCalledWith(
      'applicableUnresolvedFinding',
      'NEGATIVE_SUPPRESSED:SOURCE_PARTIAL:qualityFindingRegister',
    );
    expect(result.fields['requiredEffectivenessUnverified']?.value).toBe(false);
    expect(result.state).toBe('unknown');
    expect(result.reasons).toEqual(
      expect.arrayContaining([
        'NEGATIVE_SUPPRESSED:SOURCE_PARTIAL:qualityFindingRegister',
        'SOURCE_PARTIAL:qualityFindingRegister',
        'SOURCE_PARTIAL:MAX_RECORDS:qualityFindingRegister',
      ]),
    );
  });

  it('keeps a true under partial coverage but not the known state', () => {
    const result = evaluate([
      evidence(FINDINGS, [openFinding(16)], { coverage: 'PARTIAL', reasons: ['SOURCE_PARTIAL'] }),
      evidence(ACTIONS, []),
    ]);
    expect(result.fields['applicableUnresolvedFinding']?.value).toBe(true);
    expect(result.state).toBe('unknown');
  });

  it('nulls a false at freshUntil (half-open) and folds to stale', () => {
    const result = evaluate([evidence(FINDINGS, []), evidence(ACTIONS, [])], { now: FRESH_UNTIL });
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      valueState: 'NULL_STALE',
      reasons: ['FRESHNESS_EXCEEDED:qualityFindingRegister'],
    });
    expect(result.state).toBe('stale');
  });

  it('refuses a true without a verified authoritative record', () => {
    const unverified = { ...openFinding(17), verified: false };
    const result = evaluate([evidence(FINDINGS, [unverified]), evidence(ACTIONS, [])]);
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      reasons: ['POSITIVE_UNSUPPORTED'],
    });
  });

  it('suppresses every false when the scope does not resolve', () => {
    const result = evaluate([evidence(FINDINGS, []), evidence(ACTIONS, [])], {
      scope: scopeResolution({ supplierSite: 'UNMAPPED' }),
    });
    expect(result.fields['scopeResolved']).toMatchObject({
      value: false,
      reasons: ['SCOPE_UNMAPPED:supplierSite'],
    });
    for (const field of BOOLEANS) expect(result.fields[field]?.value).toBeNull();
    expect(result.fields['scopeVersion']?.value).toBeNull();
    expect(result.state).toBe('unknown');
  });

  it('treats unresolved record applicability as unknown, and suppresses it in gating', () => {
    const candidate = record(
      18,
      { status: 'OPEN', severity: 'MINOR', effectivenessRequired: null, effectivenessStatus: null },
      {
        scope: { component: unresolved('CANDIDATE_ONLY') },
      },
    );
    const result = evaluate([evidence(FINDINGS, [candidate]), evidence(ACTIONS, [])]);
    expect(result.fields['applicableUnresolvedFinding']).toMatchObject({
      value: null,
      reasons: ['CANDIDATE_APPLICABILITY_UNRESOLVED:qualityFindingRegister'],
    });
    expect(result.fields['applicableUnresolvedFinding']?.inclusion[0]).toMatchObject({
      outcome: 'UNRESOLVED',
      reasons: ['SCOPE_DIMENSION_CANDIDATE_ONLY:component'],
    });
  });
});

describe('applicability', () => {
  const spec = {
    combine: 'ALL' as const,
    dimensions: [
      {
        dimension: 'component',
        recordScopeField: 'component',
        match: 'CANONICAL_IN_FAMILY' as const,
        whenRecordValueMissing: 'NOT_CONSTRAINED' as const,
      },
    ],
  };

  it('matches a family member through the injected lookup', () => {
    const member = record(19, {}, { scope: { component: mismatch('BRK-17-LH') } });
    const lookup = (_dim: string, m: string, family: string) => m.startsWith(family);
    expect(applicabilityOf(spec, member, scopeResolution(), lookup).outcome).toBe('APPLICABLE');
    expect(applicabilityOf(spec, member, scopeResolution()).outcome).toBe('UNRESOLVED');
  });

  it('lets a missing value not constrain when the profile says so', () => {
    const bare = record(20, {}, { scope: { component: undefined } });
    expect(applicabilityOf(spec, bare, scopeResolution()).outcome).toBe('APPLICABLE');
  });
});

describe('optional defaults and the snapshot state', () => {
  it('applies a default to an optional fact only (S05-DR-038)', () => {
    const down = evidence(ACTIONS, [], {
      coverage: 'UNAVAILABLE',
      reasons: ['SOURCE_UNAVAILABLE'],
    });
    const defaults = {
      requiredEffectivenessUnverified: {
        value: false,
        rationale: 'No corrective actions are tracked for this supplier yet.',
      },
    };
    const optional = evaluate([evidence(FINDINGS, []), down], { required: false, defaults });
    expect(optional.fields['requiredEffectivenessUnverified']).toMatchObject({
      value: false,
      valueState: 'DEFAULT_APPLIED',
    });
    expect(optional.appliedDefaults).toEqual([
      {
        fact: 'qualityContext',
        field: 'requiredEffectivenessUnverified',
        value: false,
        rationale: defaults.requiredEffectivenessUnverified.rationale,
        sourceKey: ACTIONS,
        reason: 'NEGATIVE_SUPPRESSED:SOURCE_UNAVAILABLE:correctiveActionRegister',
      },
    ]);
    const required = evaluate([evidence(FINDINGS, []), down], { defaults });
    expect(required.fields['requiredEffectivenessUnverified']?.value).toBeNull();
    expect(required.appliedDefaults).toEqual([]);
  });

  it('takes the worst required state and ignores optional facts (S05-DR-105)', () => {
    expect(
      snapshotState([
        { required: true, state: 'known' },
        { required: true, state: 'stale' },
        { required: false, state: 'conflict' },
      ]),
    ).toBe('stale');
    expect(
      snapshotState([
        { required: true, state: 'unknown' },
        { required: true, state: 'conflict' },
      ]),
    ).toBe('conflict');
  });

  it('keeps the evaluation time out of the derivation', () => {
    expect(evaluate([evidence(FINDINGS, []), evidence(ACTIONS, [])], { now: NOW }).state).toBe(
      'known',
    );
  });
});
