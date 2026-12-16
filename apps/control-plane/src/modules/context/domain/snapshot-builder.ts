import type {
  AccessContext,
  AdapterOutcome,
  ContextAdapterKind,
  ContextSnapshot,
  CssId,
  DataOrigin,
  DiscoverySummary,
  FactState,
  Instant,
  ObservedObject,
  PrincipalType,
  ScopeRef,
  ScopeResolution,
  SnapshotPurpose,
  SnapshotVersions,
  SourceCoverage,
  CheckpointKind,
  CctId,
  Sha256,
} from '@procedureos/contracts';
import { snapshotFreshUntil } from './freshness.js';
import { changedFieldPaths, snapshotHash } from './snapshot-hash.js';
import type { FactEvaluation } from './state.js';
import { snapshotState } from './state.js';

/**
 * Builds an immutable snapshot (S05-DR-130 – -132): per-source coverage, per-field facts,
 * versions, consistency, the run link and the changed fields, then the DR-131 hash. Pure.
 */

/** A source as stored: the contract's coverage entry plus what only the store keeps. */
export type SourceRecord = SourceCoverage & {
  readonly adapterKind: ContextAdapterKind;
  readonly outcome: AdapterOutcome | 'NOT_QUERIED';
  readonly principalRef: string;
  readonly pagesFetched: number;
  readonly candidateCount?: number;
  readonly unsupportedFields: readonly string[];
  readonly missingScopes: readonly string[];
  readonly queryFingerprint?: Sha256;
  readonly upstreamQueryId?: string;
  readonly defaultApplied: boolean;
  /** Keys, versions and mapped values for replay; never titles (S05-DR-171). */
  readonly observed: readonly ObservedObject[];
};

export type BuiltSnapshot = {
  readonly snapshot: ContextSnapshot;
  readonly sources: readonly SourceRecord[];
  readonly contractVersion: string;
  readonly correlationId: string;
  readonly discoverySnapshotIds: readonly CssId[];
  readonly createdAt: Instant;
};

export type SnapshotBuildInput = {
  readonly id: CssId;
  readonly purpose: SnapshotPurpose;
  readonly checkpoint?: CheckpointKind;
  readonly runId?: ContextSnapshot['runId'];
  readonly contract: {
    readonly id: CctId;
    readonly ref: ContextSnapshot['contract']['ref'];
    readonly hash: Sha256;
    readonly version: string;
    readonly policy: ContextSnapshot['policy'];
    readonly maxAgeSeconds: number;
  };
  readonly scope: {
    readonly ref: ScopeRef;
    readonly hash: Sha256;
    readonly resolution: ScopeResolution;
  };
  readonly evaluation: {
    readonly accessContext: AccessContext;
    readonly principalKind: PrincipalType;
    readonly principalRef: string;
    readonly evaluationTime: Instant;
  };
  readonly facts: readonly {
    readonly name: string;
    readonly schemaRef: ContextSnapshot['facts'][string]['schemaRef'];
    readonly required: boolean;
    readonly evaluation: Pick<FactEvaluation, 'state' | 'reasons' | 'fields' | 'appliedDefaults'>;
  }[];
  readonly sources: readonly SourceRecord[];
  readonly versions: SnapshotVersions;
  readonly discovery: DiscoverySummary;
  readonly discoverySnapshotIds?: readonly CssId[];
  /** The latest snapshot of the same run and contract (S05-DR-132). */
  readonly previous: { readonly id: CssId; readonly facts: ContextSnapshot['facts'] } | null;
  readonly reusedFromSnapshotId?: CssId;
  readonly live: boolean;
  readonly sandbox: boolean;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
  readonly correlationId: string;
  readonly createdAt: Instant;
};

/** The snapshot as the contract shows it: the stored extras are left out. */
export function coverageOf(s: SourceRecord): SourceCoverage {
  return {
    sourceKey: s.sourceKey,
    role: s.role,
    adapterRef: s.adapterRef,
    coverage: s.coverage,
    reasons: s.reasons,
    declaredScope: s.declaredScope,
    accessContext: s.accessContext,
    checkedAt: s.checkedAt,
    ...(s.maxAgeSeconds === undefined ? {} : { maxAgeSeconds: s.maxAgeSeconds }),
    ...(s.freshUntil === undefined ? {} : { freshUntil: s.freshUntil }),
    durationMs: s.durationMs,
    recordsReturned: s.recordsReturned,
    truncated: s.truncated,
    ...(s.truncationReason === undefined ? {} : { truncationReason: s.truncationReason }),
    ...(s.callPath === undefined ? {} : { callPath: s.callPath }),
    live: s.live,
  };
}

export function buildSnapshot(given: SnapshotBuildInput): BuiltSnapshot {
  // Sources in key order, as the store reads them back.
  const input = {
    ...given,
    sources: [...given.sources].sort((a, b) =>
      a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0,
    ),
  };
  const facts: ContextSnapshot['facts'] = {};
  for (const fact of input.facts) {
    facts[fact.name] = {
      schemaRef: fact.schemaRef,
      required: fact.required,
      state: fact.evaluation.state,
      fields: fact.evaluation.fields,
    };
  }
  const required = input.facts.filter((f) => f.required);
  const states: { required: boolean; state: FactState }[] = input.facts.map((f) => ({
    required: f.required,
    state: f.evaluation.state,
  }));
  const checkedAt = input.sources.reduce<Instant>(
    (latest, s) => (Date.parse(s.checkedAt) > Date.parse(latest) ? s.checkedAt : latest),
    input.sources[0]?.checkedAt ?? input.evaluation.evaluationTime,
  );
  const observed = Object.fromEntries(input.sources.map((s) => [s.sourceKey, s.observed]));
  const unhashed = {
    id: input.id,
    purpose: input.purpose,
    ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    contract: { id: input.contract.id, ref: input.contract.ref, hash: input.contract.hash },
    scope: input.scope,
    evaluation: {
      ...input.evaluation,
      checkedAt,
      freshUntil: snapshotFreshUntil(input.sources),
    },
    state: snapshotState(states),
    stateReasons: [...new Set(required.flatMap((f) => f.evaluation.reasons))].slice(0, 64),
    facts,
    sources: input.sources.map(coverageOf),
    appliedDefaults: input.facts.flatMap((f) => f.evaluation.appliedDefaults),
    versions: input.versions,
    discovery: input.discovery,
    consistency: {
      model: 'READ_AT_CHECKPOINT' as const,
      atomicExternalLock: false as const,
      maxAgeSeconds: input.contract.maxAgeSeconds,
    },
    policy: input.contract.policy,
    ...(input.previous === null ? {} : { previousSnapshotId: input.previous.id }),
    changedFields: changedFieldPaths(input.previous, { id: input.id, facts }),
    ...(input.reusedFromSnapshotId === undefined
      ? {}
      : { reusedFromSnapshotId: input.reusedFromSnapshotId }),
    live: input.live,
    sandbox: input.sandbox,
    dataOrigin: input.dataOrigin,
    ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
  };
  const snapshot: ContextSnapshot = { ...unhashed, hash: snapshotHash(unhashed, observed) };
  return {
    snapshot,
    sources: input.sources,
    contractVersion: input.contract.version,
    correlationId: input.correlationId,
    discoverySnapshotIds: input.discoverySnapshotIds ?? [],
    createdAt: input.createdAt,
  };
}
