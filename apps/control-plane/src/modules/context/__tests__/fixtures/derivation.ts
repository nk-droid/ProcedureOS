import { SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';
import type {
  CanonicalKey,
  DomainValue,
  Instant,
  MappingResolutionState,
  ScopeResolution,
} from '@procedureos/contracts';
import type { DeclarativeFieldRule } from '@procedureos/extension-sdk';
import type {
  DerivationRecord,
  ResolvedScopeValue,
  SourceEvidence,
} from '../../domain/deriver/types.js';
import { evaluateFact } from '../../domain/state.js';
import type { FactEvaluation, FactEvaluationInput } from '../../domain/state.js';
import { REFERENCE_PROFILE } from './scoped-quality.js';

/** Derivation fixtures over the SRS §8.5 schema and the reference profile (design §5.4). */
export const SCHEMA = SCOPED_QUALITY_CONTEXT_SCHEMA_V1;
export const RULES: readonly DeclarativeFieldRule[] =
  REFERENCE_PROFILE.deriverRules[0]?.rules ?? [];
export const NOW = '2026-12-16T10:00:00.000Z' as Instant;
export const FRESH_UNTIL = '2026-12-16T10:02:00.000Z' as Instant;
export const FINDINGS = 'qualityFindingRegister';
export const ACTIONS = 'correctiveActionRegister';
export const SNAPSHOT_ID = 'css_01KCN0000000000000000000AA';

/** The scope under evaluation: dimension → canonical ID. */
export const SCOPE_IDS: Readonly<Record<string, string>> = {
  supplierSite: 'ACME-PLZ',
  receivingPlant: 'PLANT-7',
  component: 'BRK-17',
  revision: 'BRK-17/C',
};

export function scopeResolution(
  states: Readonly<Record<string, MappingResolutionState>> = {},
): ScopeResolution {
  const dimensions = Object.entries(SCOPE_IDS).map(([dimension, canonicalId]) => {
    const state = states[dimension] ?? 'RESOLVED';
    return {
      dimension,
      state,
      canonicalId: state === 'RESOLVED' ? canonicalId : null,
      mappingIds: [],
      mappingVersions: [],
    };
  });
  return { dimensions, resolved: dimensions.every((d) => d.state === 'RESOLVED') };
}

const resolvedTo = (canonical: string): ResolvedScopeValue => ({
  external: canonical,
  canonical,
  state: 'RESOLVED',
});

export function record(
  issueId: number,
  fields: Readonly<Record<string, DomainValue>>,
  overrides: {
    scope?: Readonly<Record<string, ResolvedScopeValue | undefined>>;
    verified?: boolean;
    provenance?: DerivationRecord['provenance'];
  } = {},
): DerivationRecord {
  const scopeValues: Record<string, ResolvedScopeValue> = {};
  for (const [dim, id] of Object.entries(SCOPE_IDS)) {
    const value =
      overrides.scope && Object.hasOwn(overrides.scope, dim)
        ? overrides.scope[dim]
        : resolvedTo(id);
    if (value !== undefined) scopeValues[dim] = value;
  }
  return {
    objectKey: `jira:issue:${String(issueId)}` as CanonicalKey,
    version: '3',
    verified: overrides.verified ?? true,
    provenance: overrides.provenance ?? 'AUTHORITATIVE_SOURCE',
    queryMethod: 'DIRECT_SOURCE_API',
    fields,
    scopeValues,
  };
}

export const mismatch = (canonical: string): ResolvedScopeValue => resolvedTo(canonical);
export const unresolved = (state: MappingResolutionState): ResolvedScopeValue => ({
  external: 'Acme Plauen',
  canonical: null,
  state,
});

export function evidence(
  sourceKey: string,
  records: readonly DerivationRecord[],
  overrides: Partial<SourceEvidence> = {},
): SourceEvidence {
  return {
    sourceKey,
    system: 'JIRA',
    accessContext: 'INVOKING_USER',
    checkedAt: NOW,
    coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
    reasons: [],
    freshUntil: FRESH_UNTIL,
    unverifiableCandidates: 0,
    records,
    ...overrides,
  };
}

export const openFinding = (id: number, severity = 'MAJOR') =>
  record(id, { status: 'OPEN', severity, effectivenessRequired: null, effectivenessStatus: null });
export const closedFinding = (id: number) =>
  record(id, {
    status: 'CLOSED',
    severity: 'CRITICAL',
    effectivenessRequired: null,
    effectivenessStatus: null,
  });
export const action = (id: number, effectivenessStatus: string, required = true) =>
  record(id, {
    status: 'OPEN',
    severity: null,
    effectivenessRequired: required,
    effectivenessStatus,
  });

export function evaluate(
  sources: readonly SourceEvidence[],
  options: Partial<FactEvaluationInput> = {},
): FactEvaluation {
  return evaluateFact({
    schema: SCHEMA,
    rules: RULES,
    sources: Object.fromEntries(sources.map((s) => [s.sourceKey, s])),
    scope: scopeResolution(),
    scopeVersion: 'qsc_01KCN0000000000000000000QS',
    snapshotId: SNAPSHOT_ID,
    factName: 'qualityContext',
    required: true,
    now: NOW,
    ...options,
  });
}
