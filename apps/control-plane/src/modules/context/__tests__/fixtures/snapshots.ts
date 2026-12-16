import type {
  AccessContext,
  CctId,
  CheckpointKind,
  ContextSnapshot,
  CssId,
  Instant,
  ObservedObject,
  Sha256,
  SnapshotPurpose,
} from '@procedureos/contracts';
import { DERIVER_ENGINE_VERSION } from '../../domain/deriver/derive.js';
import type { SourceEvidence } from '../../domain/deriver/types.js';
import { sourceFreshUntil } from '../../domain/freshness.js';
import type { SnapshotBuildInput, SourceRecord } from '../../domain/snapshot-builder.js';
import {
  ACTIONS,
  FINDINGS,
  NOW,
  SCOPE_IDS,
  closedFinding,
  evaluate,
  evidence,
  openFinding,
  scopeResolution,
} from './derivation.js';
import { scopedQualityContract } from './scoped-quality.js';

/** Snapshot inputs over the derivation fixtures (design §3.7 – 3.9). */
export const SCOPE_HASH = `sha256:${'5'.repeat(64)}` as Sha256;
export const EVALUATOR = '557058:evaluator';
const CONTRACT = scopedQualityContract();

function observedOf(source: SourceEvidence): ObservedObject[] {
  return source.records.map((r) => ({
    key: r.objectKey,
    version: r.version,
    verified: r.verified,
    domain: { ...r.fields },
    scopeValues: Object.fromEntries(
      Object.entries(r.scopeValues).map(([dim, v]) => [
        dim,
        { external: v.external, canonical: v.canonical, state: v.state },
      ]),
    ),
  }));
}

export function sourceRecord(
  source: SourceEvidence,
  overrides: Partial<SourceRecord> = {},
): SourceRecord {
  return {
    sourceKey: source.sourceKey,
    role: 'REQUIRED',
    adapterRef: 'adapter:jira-scoped-quality@1.0.0' as SourceRecord['adapterRef'],
    coverage: source.coverage,
    reasons: [...source.reasons],
    declaredScope: { templateRef: 'jql:open-findings@1.0.0', projectIds: ['10001'] },
    accessContext: source.accessContext,
    checkedAt: source.checkedAt,
    maxAgeSeconds: 120,
    freshUntil: sourceFreshUntil(source.checkedAt, 120),
    durationMs: 42,
    recordsReturned: source.records.length,
    truncated: false,
    callPath: 'GATEWAY_USER',
    live: true,
    adapterKind: 'AUTHORITATIVE',
    outcome: 'OK',
    principalRef: EVALUATOR,
    pagesFetched: 1,
    unsupportedFields: [],
    missingScopes: [],
    defaultApplied: false,
    observed: observedOf(source),
    ...overrides,
  };
}

export type SnapshotOptions = {
  readonly id: CssId;
  readonly contractId: CctId;
  readonly contractRef?: string;
  readonly contractHash?: Sha256;
  readonly purpose?: SnapshotPurpose;
  readonly checkpoint?: CheckpointKind;
  readonly runId?: ContextSnapshot['runId'];
  readonly principalRef?: string;
  readonly accessContext?: AccessContext;
  readonly sandbox?: boolean;
  readonly evaluationTime?: Instant;
  readonly adverse?: boolean;
  readonly previous?: SnapshotBuildInput['previous'];
};

export function snapshotInput(o: SnapshotOptions): SnapshotBuildInput {
  const findings = evidence(
    FINDINGS,
    o.adverse === true ? [openFinding(12, 'CRITICAL')] : [closedFinding(10)],
  );
  const actions = evidence(ACTIONS, []);
  const purpose = o.purpose ?? 'CHECKPOINT';
  const sandbox = o.sandbox ?? false;
  const accessContext = o.accessContext ?? (sandbox ? 'SANDBOX_USER' : 'INVOKING_USER');
  return {
    id: o.id,
    purpose,
    ...(purpose === 'CHECKPOINT' ? { checkpoint: o.checkpoint ?? 'RUN_START' } : {}),
    ...(o.runId === undefined ? {} : { runId: o.runId }),
    contract: {
      id: o.contractId,
      ref: (o.contractRef ??
        'context-contract:manufacturing.scoped-supplier-qualification@1.0.0') as ContextSnapshot['contract']['ref'],
      hash: o.contractHash ?? (`sha256:${'c'.repeat(64)}` as Sha256),
      version: '1.0.0',
      policy: {
        onIncomplete: CONTRACT.onIncomplete,
        onConflict: CONTRACT.onConflict,
        onStale: CONTRACT.onStale,
      },
      maxAgeSeconds: 120,
    },
    scope: {
      ref: {
        kind: 'QUALIFICATION_SCOPE',
        scopeVersionId: 'qsc_01KCN0000000000000000000QS',
        scopeHash: SCOPE_HASH,
        dimensions: Object.entries(SCOPE_IDS).map(([dimension, canonicalId]) => ({
          dimension,
          canonicalKind:
            dimension === 'supplierSite'
              ? 'SUPPLIER_SITE'
              : dimension === 'receivingPlant'
                ? 'RECEIVING_PLANT'
                : dimension === 'component'
                  ? 'COMPONENT'
                  : 'COMPONENT_REVISION',
          canonicalId,
        })),
        discoveryAnchors: [],
      },
      hash: SCOPE_HASH,
      resolution: scopeResolution(),
    },
    evaluation: {
      accessContext,
      principalKind: 'USER',
      principalRef: o.principalRef ?? EVALUATOR,
      evaluationTime: o.evaluationTime ?? NOW,
    },
    facts: [
      {
        name: 'qualityContext',
        schemaRef:
          'schema:scoped-quality-context@1.0.0' as ContextSnapshot['facts'][string]['schemaRef'],
        required: true,
        evaluation: evaluate([findings, actions], { snapshotId: o.id }),
      },
    ],
    sources: [findings, actions].map((s) =>
      sourceRecord({ ...s, accessContext }, { principalRef: o.principalRef ?? EVALUATOR }),
    ),
    versions: {
      adapters: { 'adapter:jira-scoped-quality': '1.0.0' },
      graphQueries: {},
      fieldMappings: {},
      relmap: null,
      profile: 'profile:scoped-quality@1.0.0' as ContextSnapshot['versions']['profile'],
      deriverEngine: DERIVER_ENGINE_VERSION,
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
    previous: o.previous ?? null,
    live: !sandbox,
    sandbox,
    dataOrigin: sandbox ? 'SANDBOX' : 'LIVE',
    correlationId: 'cor-snapshot-test',
    createdAt: o.evaluationTime ?? NOW,
  };
}
