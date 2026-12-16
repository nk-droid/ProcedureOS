import { z } from 'zod';
import { PRINCIPAL_TYPES } from '../context.js';
import {
  AccessContext,
  CoverageState,
  DataOrigin,
  FactState,
  ProvenanceClass,
  QueryMethod,
  VerificationStatus,
} from '../enums.js';
import { zId, zInstant, zJsonValue } from '../validation/index.js';
import { OptionalDefault, zOnPolicy } from './contract.js';
import {
  AdapterCallPath,
  CheckpointKind,
  ContextRelationshipType,
  ContextSourceSystem,
  GraphCallPath,
  MappingResolutionState,
  SnapshotPurpose,
  SourceTruncationReason,
  zContextReason,
} from './enums.js';
import {
  zCanonicalKey,
  zCctId,
  zContextRef,
  zCssId,
  zFactName,
  zJqlTemplateRef,
  zSmpId,
  zSourceKey,
} from './ids.js';
import { ScopeRef, ScopeResolution, zSha256 } from './scope.js';
import { zDomainValue } from './adapter.js';

/**
 * Immutable context snapshots (design §3.7 – 3.9, §3.13, §4.2; S05-DR-010 – DR-013, DR-130 –
 * DR-133). Snapshots hold object keys, versions and mapped domain values for replay; never titles,
 * descriptions or JQL bound values (S05-DR-171).
 */

const reasons = z.array(zContextReason).max(64);
const MAX_REFS = 1000;

/** `objectKey: 'none'` records a source consulted with no records (design §3.13). */
export const zSourceObjectKey = z.union([zCanonicalKey, z.literal('none')]);

export const SourceRef = z.strictObject({
  system: ContextSourceSystem,
  objectKey: zSourceObjectKey,
  version: z.string().max(64).nullable(),
  retrievedAt: zInstant,
  accessContext: AccessContext,
  queryMethod: QueryMethod,
  discoveredVia: z.literal('TEAMWORK_GRAPH').optional(),
  mappingIds: z.array(zSmpId).max(100),
  relationship: ContextRelationshipType.optional(),
  /** Contract source, e.g. `qualityFindingRegister`. */
  sourceKey: zSourceKey,
  /** With `objectKey: 'none'`, why nothing was observed, e.g. `NO_RECORDS`. */
  reason: z.string().max(64).optional(),
});
export type SourceRef = z.output<typeof SourceRef>;

/** Applicability of one considered record (design §5.4); drives CPR-02 explanations. */
export const InclusionResult = z.strictObject({
  objectKey: zCanonicalKey,
  outcome: z.enum(['APPLICABLE', 'NOT_APPLICABLE', 'UNRESOLVED']),
  filter: z.enum(['TRUE', 'FALSE', 'UNKNOWN']),
  /** e.g. `SCOPE_DIMENSION_MISMATCH:componentRevision`. */
  reasons: z.array(z.string().max(160)).max(32),
});
export type InclusionResult = z.output<typeof InclusionResult>;

export const ObservedObject = z.strictObject({
  key: zCanonicalKey,
  version: z.string().max(64).nullable(),
  discoveredVia: z.literal('TEAMWORK_GRAPH').optional(),
  verified: z.boolean(),
  /** Mapped values only (CONFIDENTIAL). */
  domain: z.record(zFactName, zDomainValue),
  scopeValues: z.record(
    zFactName,
    z.strictObject({
      external: z.string().max(512).nullable(),
      canonical: z.string().max(128).nullable(),
      state: MappingResolutionState,
    }),
  ),
});
export type ObservedObject = z.output<typeof ObservedObject>;

export const FIELD_VALUE_STATES = [
  'VALUE',
  'NULL_UNKNOWN',
  'NULL_CONFLICT',
  'NULL_STALE',
  'DEFAULT_APPLIED',
  'SYSTEM',
] as const;
export const FieldValueState = z.enum(FIELD_VALUE_STATES);
export type FieldValueState = z.infer<typeof FieldValueState>;

export const FactFieldValue = z.strictObject({
  /** `null` = not known (CDR-005). */
  value: zJsonValue({ maxDepth: 4, maxBytes: 64 * 1024 }).nullable(),
  valueState: FieldValueState,
  reasons,
  provenanceClass: ProvenanceClass,
  queryMethods: z.array(QueryMethod).max(4),
  discoveryMethods: z.array(QueryMethod).max(4),
  verificationStatus: VerificationStatus,
  /** True iff a supporting ref came from a live Graph query in this resolution (S05-DR-013). */
  graphAttributed: z.boolean(),
  sourceRefs: z.array(SourceRef).max(MAX_REFS),
  inclusion: z.array(InclusionResult).max(MAX_REFS),
});
export type FactFieldValue = z.output<typeof FactFieldValue>;

export const SourceCoverage = z.strictObject({
  sourceKey: z.string().max(96),
  role: z.enum(['REQUIRED', 'OPTIONAL', 'DISCOVERY']),
  adapterRef: zContextRef('adapter'),
  coverage: CoverageState,
  reasons,
  /** Never the bound values themselves (S05-DR-171). */
  declaredScope: z.strictObject({
    templateRef: zJqlTemplateRef.optional(),
    projectIds: z.array(z.string().max(20)).max(50),
    boundValuesHash: zSha256.optional(),
    fieldMappingVersion: z.string().max(120).optional(),
  }),
  accessContext: AccessContext,
  checkedAt: zInstant,
  maxAgeSeconds: z.number().int().min(1).max(86_400).optional(),
  freshUntil: zInstant.optional(),
  durationMs: z.number().int().min(0).max(3_600_000),
  recordsReturned: z.number().int().min(0).max(1_000_000),
  truncated: z.boolean(),
  truncationReason: SourceTruncationReason.optional(),
  callPath: AdapterCallPath.optional(),
  live: z.boolean(),
});
export type SourceCoverage = z.output<typeof SourceCoverage>;

export const AppliedDefault = z.strictObject({
  fact: zFactName,
  field: zFactName,
  value: OptionalDefault.shape.value,
  rationale: z.string().max(2000),
  sourceKey: zSourceKey,
  reason: zContextReason,
});
export type AppliedDefault = z.output<typeof AppliedDefault>;

export const DiscoverySummary = z.strictObject({
  attempted: z.boolean(),
  callPath: GraphCallPath.optional(),
  batches: z.array(zCssId).max(20),
  candidateCount: z.number().int().min(0).max(100_000),
  verifiedCount: z.number().int().min(0).max(100_000),
  unverifiableCount: z.number().int().min(0).max(100_000),
  outcome: z.enum(['USED', 'NONE_RECENT', 'DISABLED', 'UNAVAILABLE', 'NOT_APPLICABLE_PRINCIPAL']),
  live: z.boolean(),
});
export type DiscoverySummary = z.output<typeof DiscoverySummary>;

const versionMap = z.record(z.string().max(160), z.string().max(160));

/** What a snapshot was computed with (design §3.7 `versions`). */
export const SnapshotVersions = z.strictObject({
  adapters: versionMap,
  graphQueries: versionMap,
  fieldMappings: versionMap,
  relmap: z.string().max(64).nullable(),
  profile: zContextRef('profile').nullable(),
  deriverEngine: z.string().max(64),
});
export type SnapshotVersions = z.output<typeof SnapshotVersions>;

export const SnapshotPolicy = z.strictObject({
  onIncomplete: zOnPolicy,
  onConflict: zOnPolicy,
  onStale: zOnPolicy,
});

export const SnapshotConsistency = z.strictObject({
  model: z.literal('READ_AT_CHECKPOINT'),
  /** No atomic lock over external state is claimed (CDR-021). */
  atomicExternalLock: z.literal(false),
  maxAgeSeconds: z.number().int().min(1).max(86_400),
});

export const ContextSnapshot = z
  .strictObject({
    id: zCssId,
    purpose: SnapshotPurpose,
    checkpoint: CheckpointKind.optional(),
    runId: zId('run').optional(),
    contract: z.strictObject({ id: zCctId, ref: zContextRef('context-contract'), hash: zSha256 }),
    scope: z.strictObject({ ref: ScopeRef, hash: zSha256, resolution: ScopeResolution }),
    evaluation: z.strictObject({
      accessContext: AccessContext,
      principalKind: z.enum(PRINCIPAL_TYPES),
      principalRef: z.string().max(160),
      evaluationTime: zInstant,
      checkedAt: zInstant,
      freshUntil: zInstant.nullable(),
    }),
    state: FactState,
    stateReasons: reasons,
    facts: z.record(
      zFactName,
      z.strictObject({
        schemaRef: zContextRef('schema'),
        required: z.boolean(),
        state: FactState,
        fields: z.record(zFactName, FactFieldValue),
      }),
    ),
    sources: z.array(SourceCoverage).max(40),
    appliedDefaults: z.array(AppliedDefault).max(64),
    versions: SnapshotVersions,
    discovery: DiscoverySummary,
    consistency: SnapshotConsistency,
    policy: SnapshotPolicy,
    previousSnapshotId: zCssId.optional(),
    /** Fact paths changed versus the previous snapshot (S05-DR-132). */
    changedFields: z.array(z.string().max(129)).max(256),
    reusedFromSnapshotId: zCssId.optional(),
    live: z.boolean(),
    sandbox: z.boolean(),
    dataOrigin: DataOrigin,
    namespace: z.string().max(64).optional(),
    hash: zSha256,
  })
  .superRefine((snapshot, ctx) => {
    if ((snapshot.purpose === 'CHECKPOINT') !== (snapshot.checkpoint !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['checkpoint'],
        message: 'A checkpoint is named exactly when the purpose is CHECKPOINT',
      });
    }
    if (snapshot.sandbox !== (snapshot.evaluation.accessContext === 'SANDBOX_USER')) {
      ctx.addIssue({
        code: 'custom',
        path: ['evaluation', 'accessContext'],
        message: 'SANDBOX_USER exactly for sandbox snapshots',
      });
    }
    if (
      snapshot.evaluation.accessContext === 'APP_SERVICE_PRINCIPAL' &&
      snapshot.purpose !== 'BACKGROUND_REFRESH'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['evaluation', 'accessContext'],
        message: 'APP_SERVICE_PRINCIPAL only for BACKGROUND_REFRESH (D-11)',
      });
    }
  });
export type ContextSnapshot = z.output<typeof ContextSnapshot>;
