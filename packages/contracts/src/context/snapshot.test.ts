import { describe, expect, it } from 'vitest';
import { AdapterResult } from './adapter.js';
import { ExplanationChain } from './explanation.js';
import { ContextSnapshot } from './snapshot.js';
import { ScopeRef } from './scope.js';
import { SubjectResolutionResult } from './mapping.js';

/** T05-004: snapshot, adapter, explanation and resolution shapes (design §4.2). */

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const HASH = `sha256:${'b'.repeat(64)}`;
const AT = '2026-12-16T09:30:00.000Z';

const scope = {
  kind: 'QUALIFICATION_SCOPE',
  scopeVersionId: `qsc_${ULID}`,
  scopeHash: HASH,
  dimensions: [
    { dimension: 'supplierSite', canonicalKind: 'SUPPLIER_SITE', canonicalId: 'SUP-ACME-SITE-01' },
    { dimension: 'revision', canonicalKind: 'COMPONENT_REVISION', canonicalId: 'BRK-17/C' },
  ],
  discoveryAnchors: ['jira:issue:10231'],
};

const unknownField = {
  value: null,
  valueState: 'NULL_UNKNOWN',
  reasons: ['NEGATIVE_SUPPRESSED:SOURCE_PARTIAL:qualityFindingRegister'],
  provenanceClass: 'AUTHORITATIVE_SOURCE',
  queryMethods: ['DIRECT_SOURCE_API'],
  discoveryMethods: [],
  verificationStatus: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
  graphAttributed: false,
  sourceRefs: [
    {
      system: 'JIRA',
      objectKey: 'none',
      version: null,
      retrievedAt: AT,
      accessContext: 'INVOKING_USER',
      queryMethod: 'DIRECT_SOURCE_API',
      mappingIds: [],
      sourceKey: 'qualityFindingRegister',
      reason: 'NO_RECORDS',
    },
  ],
  inclusion: [],
};

const snapshot = {
  id: `css_${ULID}`,
  purpose: 'CHECKPOINT',
  checkpoint: 'RUN_START',
  runId: `run_${ULID}`,
  contract: {
    id: `cct_${ULID}`,
    ref: 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
    hash: HASH,
  },
  scope: {
    ref: scope,
    hash: HASH,
    resolution: {
      dimensions: [
        {
          dimension: 'supplierSite',
          state: 'RESOLVED',
          canonicalId: 'SUP-ACME-SITE-01',
          mappingIds: [`smp_${ULID}`],
          mappingVersions: [1],
        },
      ],
      resolved: true,
    },
  },
  evaluation: {
    accessContext: 'INVOKING_USER',
    principalKind: 'USER',
    principalRef: '557058:role-quality-reviewer',
    evaluationTime: AT,
    checkedAt: AT,
    freshUntil: '2026-12-16T09:32:00.000Z',
  },
  state: 'unknown',
  stateReasons: ['SOURCE_PARTIAL:qualityFindingRegister'],
  facts: {
    qualityContext: {
      schemaRef: 'schema:scoped-quality-context@1.0.0',
      required: true,
      state: 'unknown',
      fields: { applicableUnresolvedFinding: unknownField },
    },
  },
  sources: [
    {
      sourceKey: 'qualityFindingRegister',
      role: 'REQUIRED',
      adapterRef: 'adapter:jira-scoped-quality@1.0.0',
      coverage: 'PARTIAL',
      reasons: ['SOURCE_PARTIAL'],
      declaredScope: { projectIds: ['10000'] },
      accessContext: 'INVOKING_USER',
      checkedAt: AT,
      maxAgeSeconds: 120,
      durationMs: 840,
      recordsReturned: 1000,
      truncated: true,
      truncationReason: 'MAX_RECORDS',
      callPath: 'GATEWAY_USER',
      live: true,
    },
  ],
  appliedDefaults: [],
  versions: {
    adapters: { 'adapter:jira-scoped-quality@1.0.0': '1.0.0' },
    graphQueries: {},
    fieldMappings: {},
    relmap: null,
    profile: null,
    deriverEngine: '1.0.0',
  },
  discovery: {
    attempted: false,
    batches: [],
    candidateCount: 0,
    verifiedCount: 0,
    unverifiableCount: 0,
    outcome: 'DISABLED',
    live: false,
  },
  consistency: { model: 'READ_AT_CHECKPOINT', atomicExternalLock: false, maxAgeSeconds: 120 },
  policy: {
    onIncomplete: 'context_review_and_hold',
    onConflict: 'context_review_and_hold',
    onStale: 'block',
  },
  changedFields: [],
  live: true,
  sandbox: false,
  dataOrigin: 'LIVE',
  hash: HASH,
};

describe('ContextSnapshot', () => {
  it('accepts a checkpoint snapshot with a typed unknown', () => {
    expect(ContextSnapshot.safeParse(snapshot).success).toBe(true);
    expect(ScopeRef.safeParse(scope).success).toBe(true);
  });

  it('names a checkpoint exactly for CHECKPOINT snapshots', () => {
    expect(ContextSnapshot.safeParse({ ...snapshot, purpose: 'PREVIEW' }).success).toBe(false);
    const noCheckpoint = Object.fromEntries(
      Object.entries(snapshot).filter(([key]) => key !== 'checkpoint'),
    );
    expect(ContextSnapshot.safeParse(noCheckpoint).success).toBe(false);
  });

  it('keeps sandbox and app-principal snapshots apart from checkpoints (D-11)', () => {
    expect(ContextSnapshot.safeParse({ ...snapshot, sandbox: true }).success).toBe(false);
    expect(
      ContextSnapshot.safeParse({
        ...snapshot,
        evaluation: { ...snapshot.evaluation, accessContext: 'APP_SERVICE_PRINCIPAL' },
      }).success,
    ).toBe(false);
  });

  it('never claims an atomic external lock (CDR-021)', () => {
    expect(
      ContextSnapshot.safeParse({
        ...snapshot,
        consistency: { ...snapshot.consistency, atomicExternalLock: true },
      }).success,
    ).toBe(false);
  });
});

describe('AdapterResult', () => {
  const result = {
    outcome: 'PARTIAL',
    records: [],
    completeness: {
      assertedComplete: false,
      pagesFetched: 10,
      recordsReturned: 1000,
      truncated: true,
      truncationReason: 'MAX_RECORDS',
      paginationConsistent: true,
    },
    access: { permissionLimited: 'NO', issueSecurity: 'ATTESTED' },
    unsupportedFields: [],
    missingScopes: [],
    checkedAt: AT,
    durationMs: 900,
    callPath: 'GATEWAY_USER',
  };

  it('accepts a truncated, non-complete result', () => {
    expect(AdapterResult.safeParse(result).success).toBe(true);
  });

  it('never asserts completeness when truncated (S05-DR-073)', () => {
    expect(
      AdapterResult.safeParse({
        ...result,
        completeness: { ...result.completeness, assertedComplete: true },
      }).success,
    ).toBe(false);
    expect(
      AdapterResult.safeParse({
        ...result,
        completeness: { ...result.completeness, truncationReason: undefined },
      }).success,
    ).toBe(false);
  });
});

describe('ExplanationChain', () => {
  const chain = {
    disclosureLevel: 'ACTION_ONLY',
    obligation: {
      obligationId: `obl_${ULID}`,
      revision: 1,
      requiredActionKey: 'containment',
      responsibleRole: 'qualityReviewer',
      status: 'ACTIVE',
    },
    rule: { ruleId: 'applicableQualityRisk', ruleVersion: '1.0.0' },
    facts: [],
    exclusions: [],
    safeMessageKey: 'pos.context.explanation.actionOnly',
  };

  it('discloses nothing behind an ACTION_ONLY chain (CPR-04)', () => {
    expect(ExplanationChain.safeParse(chain).success).toBe(true);
    expect(
      ExplanationChain.safeParse({
        ...chain,
        exclusions: [
          { objectKey: 'jira:issue:204', reasons: ['SCOPE_DIMENSION_MISMATCH:revision'] },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('SubjectResolutionResult', () => {
  it('carries candidates separately from establishing mappings', () => {
    expect(
      SubjectResolutionResult.safeParse({
        state: 'CANDIDATE_ONLY',
        canonicalIds: [],
        mappings: [],
        candidates: [{ id: `smp_${ULID}`, canonicalId: 'BRK-17', suggestedBy: 'FUZZY_MATCH' }],
      }).success,
    ).toBe(true);
  });
});
