import { z } from 'zod';

/**
 * Context engine enumerations (S05 design §4.2, requirements §4; proposals P-05-01, P-05-03,
 * P-05-04). The S00 §9 enums the engine shares (`FactState`, `CoverageState`, `ProvenanceClass`,
 * `QueryMethod`, `VerificationStatus`, `AccessContext`, `MappingMethod`, `DataOrigin`) stay in
 * `../enums.ts`.
 */

/** Points where a contract re-resolves context (P-05-01, S05-DR-036). */
export const CHECKPOINT_KINDS = [
  'RUN_START',
  'CONTROLLED_APPROVAL',
  'QUALIFICATION_DECISION',
  'EXTERNAL_APPLICATION',
] as const;
export const CheckpointKind = z.enum(CHECKPOINT_KINDS);
export type CheckpointKind = z.infer<typeof CheckpointKind>;

/**
 * PDL `revalidationCheckpoints` spellings (SRS §8.5) and the checkpoint each maps to, 1:1
 * (S05-DR-036). `external_application_if_configured` is the SRS sample's spelling.
 */
export const PDL_CHECKPOINT_NAMES: Readonly<Record<string, CheckpointKind>> = {
  run_start: 'RUN_START',
  controlled_approval: 'CONTROLLED_APPROVAL',
  qualification_decision: 'QUALIFICATION_DECISION',
  external_application: 'EXTERNAL_APPLICATION',
  external_application_if_configured: 'EXTERNAL_APPLICATION',
};

/** The checkpoint a PDL name stands for, or `null` for an unknown name. */
export function checkpointFromPdl(name: string): CheckpointKind | null {
  return Object.hasOwn(PDL_CHECKPOINT_NAMES, name) ? (PDL_CHECKPOINT_NAMES[name] ?? null) : null;
}

/** Why a snapshot was taken (design §3.7). */
export const SNAPSHOT_PURPOSES = [
  'CHECKPOINT',
  'PREVIEW',
  'ON_DEMAND',
  'BACKGROUND_REFRESH',
  'SANDBOX',
  'DISCOVERY',
] as const;
export const SnapshotPurpose = z.enum(SNAPSHOT_PURPOSES);
export type SnapshotPurpose = z.infer<typeof SnapshotPurpose>;

/** Kinds of canonical subject a mapping resolves to (S05-DR-050). */
export const CANONICAL_KINDS = [
  'SUPPLIER',
  'SUPPLIER_SITE',
  'RECEIVING_PLANT',
  'COMPONENT',
  'COMPONENT_REVISION',
  'COMPONENT_FAMILY',
  'MANUFACTURING_PROCESS',
  'SUBJECT',
] as const;
export const CanonicalKind = z.enum(CANONICAL_KINDS);
export type CanonicalKind = z.infer<typeof CanonicalKind>;

/** Outcome of identity resolution at a time t (S05-DR-056). */
export const MAPPING_RESOLUTION_STATES = [
  'RESOLVED',
  'AMBIGUOUS',
  'UNMAPPED',
  'CANDIDATE_ONLY',
  'EXPIRED',
  'CONFLICT',
] as const;
export const MappingResolutionState = z.enum(MAPPING_RESOLUTION_STATES);
export type MappingResolutionState = z.infer<typeof MappingResolutionState>;

/**
 * Reasons behind a non-`known` state or a non-complete coverage. Persisted with `:<sourceKey>` or
 * `:<field>` suffixes, e.g. `SOURCE_ACCESS_LIMITED:qualityFindingRegister` or
 * `NEGATIVE_SUPPRESSED:SOURCE_PARTIAL:qualityFindingRegister` (design §3.9).
 */
export const CONTEXT_STATE_REASONS = [
  'SOURCE_ACCESS_LIMITED',
  'SOURCE_UNAVAILABLE',
  'SOURCE_PARTIAL',
  'SOURCE_UNSUPPORTED',
  'SOURCE_UNKNOWN',
  'ISSUE_SECURITY_UNVERIFIED',
  'CANDIDATE_UNVERIFIABLE',
  'CANDIDATE_LIMIT',
  'CANDIDATE_APPLICABILITY_UNRESOLVED',
  'SCOPE_AMBIGUOUS',
  'SCOPE_UNMAPPED',
  'SCOPE_UNMAPPED_FOR_SOURCE',
  'SCOPE_EXPIRED',
  'SCOPE_CANDIDATE_ONLY',
  'PRINCIPAL_NOT_APPROVED',
  'FRESHNESS_EXCEEDED',
  'FIELD_CONFLICT',
  'DOMAIN_VALUE_UNMAPPED',
  'COMPLETENESS_NOT_ASSERTED',
  'INCONSISTENT_PAGINATION',
  'OPTIONAL_DEFAULT_APPLIED',
  'NO_SOURCE_CONSULTED',
  'SCOPE_UNRESOLVED',
  'POSITIVE_UNSUPPORTED',
  'NEGATIVE_SUPPRESSED',
] as const;
export const ContextStateReason = z.enum(CONTEXT_STATE_REASONS);
export type ContextStateReason = z.infer<typeof ContextStateReason>;

/** A reason with up to three suffixes, as persisted: `<REASON>(:<segment>){0,3}`. */
export const CONTEXT_REASON_PATTERN = new RegExp(
  `^(?:${CONTEXT_STATE_REASONS.join('|')})(?::[A-Za-z0-9._-]{1,128}){0,3}$`,
);
export const zContextReason = z.string().max(200).regex(CONTEXT_REASON_PATTERN);

/** ProcedureOS relationship semantics (CTX-008, S05-DR-020); not claims about native Graph types. */
export const CONTEXT_RELATIONSHIP_TYPES = [
  'GOVERNS',
  'DERIVED_FROM',
  'OWNED_BY',
  'ASSIGNED_TO',
  'RELATED_TO',
  'IMPLEMENTS',
  'EVIDENCES',
  'BLOCKED_BY',
  'SUPERSEDES',
  'AFFECTS',
  'APPROVED_BY',
  'EXECUTED_UNDER',
] as const;
export const ContextRelationshipType = z.enum(CONTEXT_RELATIONSHIP_TYPES);
export type ContextRelationshipType = z.infer<typeof ContextRelationshipType>;

/** Where an edge's native relationship came from (S05-DR-020). */
export const NATIVE_RELATIONSHIP_SOURCES = [
  'TEAMWORK_GRAPH',
  'JIRA_ISSUE_LINK',
  'JIRA_FIELD',
  'CONFLUENCE_LINK',
  'PROCEDUREOS',
  'SUBJECT_MAPPING',
] as const;
export const NativeRelationshipSource = z.enum(NATIVE_RELATIONSHIP_SOURCES);
export type NativeRelationshipSource = z.infer<typeof NativeRelationshipSource>;

/** Systems a context item comes from (S05-DR-001). */
export const CONTEXT_SOURCE_SYSTEMS = [
  'JIRA',
  'CONFLUENCE',
  'TEAMWORK_GRAPH',
  'PROCEDUREOS',
  'EXTERNAL',
] as const;
export const ContextSourceSystem = z.enum(CONTEXT_SOURCE_SYSTEMS);
export type ContextSourceSystem = z.infer<typeof ContextSourceSystem>;

/** Context item types (S05-DR-001). */
export const CONTEXT_OBJECT_TYPES = [
  'JIRA_ISSUE',
  'JIRA_PROJECT',
  'CONFLUENCE_PAGE',
  'CONFLUENCE_SPACE',
  'ATLASSIAN_USER',
  'ATLASSIAN_TEAM',
  'PROCEDURE_VERSION',
  'EXECUTION',
  'QUALIFICATION_SCOPE',
  'CANONICAL_SUBJECT',
  'GRAPH_ENTITY',
] as const;
export const ContextObjectType = z.enum(CONTEXT_OBJECT_TYPES);
export type ContextObjectType = z.infer<typeof ContextObjectType>;

/** Freshness of a cached context item (S05-DR-001). */
export const CONTEXT_FRESHNESS_STATES = [
  'FRESH',
  'STALE_SOURCE_CHANGED',
  'STALE_AGE',
  'UNKNOWN',
] as const;
export const ContextFreshnessState = z.enum(CONTEXT_FRESHNESS_STATES);
export type ContextFreshnessState = z.infer<typeof ContextFreshnessState>;

/** How much of an explanation chain a viewer may see (CDR-014, design §5.8). */
export const DISCLOSURE_LEVELS = ['FULL', 'PARTIAL', 'ACTION_ONLY'] as const;
export const DisclosureLevel = z.enum(DISCLOSURE_LEVELS);
export type DisclosureLevel = z.infer<typeof DisclosureLevel>;

/** Adapter kinds (S00 §15): discovery never asserts completeness (S05-DR-060). */
export const CONTEXT_ADAPTER_KINDS = ['DISCOVERY', 'AUTHORITATIVE'] as const;
export const ContextAdapterKind = z.enum(CONTEXT_ADAPTER_KINDS);
export type ContextAdapterKind = z.infer<typeof ContextAdapterKind>;

/** How an adapter reaches its source (design §4.2 `AdapterCapabilities.callPaths`). */
export const ADAPTER_CALL_PATHS = [
  'GATEWAY_USER',
  'GATEWAY_APP',
  'BACKEND_AS_USER',
  'FRONTEND_BRIDGE',
  'FIXTURE',
] as const;
export const AdapterCallPath = z.enum(ADAPTER_CALL_PATHS);
export type AdapterCallPath = z.infer<typeof AdapterCallPath>;

/** Teamwork Graph call paths (ADR-007 draft); the choice waits on SPK-02. */
export const GRAPH_CALL_PATHS = ['BACKEND_AS_USER', 'FRONTEND_BRIDGE'] as const;
export const GraphCallPath = z.enum(GRAPH_CALL_PATHS);
export type GraphCallPath = z.infer<typeof GraphCallPath>;

/** Outcome of one adapter call (design §4.2 `AdapterResult.outcome`). */
export const ADAPTER_OUTCOMES = [
  'OK',
  'PARTIAL',
  'DENIED',
  'UNAVAILABLE',
  'TIMEOUT',
  'UNSUPPORTED_SOURCE',
  'ERROR',
] as const;
export const AdapterOutcome = z.enum(ADAPTER_OUTCOMES);
export type AdapterOutcome = z.infer<typeof AdapterOutcome>;

/** Why an adapter stopped before the last page (S05-DR-061, S05-DR-073). */
export const TRUNCATION_REASONS = ['MAX_RECORDS', 'MAX_PAGES', 'DEADLINE', 'UPSTREAM_CAP'] as const;
export const TruncationReason = z.enum(TRUNCATION_REASONS);
export type TruncationReason = z.infer<typeof TruncationReason>;

/** A source's truncation as recorded in a snapshot: adapter reasons plus the candidate cap. */
export const SOURCE_TRUNCATION_REASONS = [...TRUNCATION_REASONS, 'CANDIDATE_LIMIT'] as const;
export const SourceTruncationReason = z.enum(SOURCE_TRUNCATION_REASONS);
export type SourceTruncationReason = z.infer<typeof SourceTruncationReason>;

/** Fact field types (S05-DR-045); PDL spelling. */
export const FACT_FIELD_TYPES = [
  'enum',
  'boolean',
  'nullable_boolean',
  'string',
  'array_of_string',
  'datetime_utc',
  'decimal',
  'integer',
] as const;
export const FactFieldType = z.enum(FACT_FIELD_TYPES);
export type FactFieldType = z.infer<typeof FactFieldType>;

/** Who supplied a fact schema (design §3.2); `TENANT` is R3. */
export const FACT_SCHEMA_ORIGINS = ['BUILTIN', 'INDUSTRY_PROFILE', 'TENANT'] as const;
export const FactSchemaOrigin = z.enum(FACT_SCHEMA_ORIGINS);
export type FactSchemaOrigin = z.infer<typeof FactSchemaOrigin>;

// ---------------------------------------------------------------------------------------------
// Subject mappings (S05-DR-050, design §3.4)

export const MAPPING_EXTERNAL_SYSTEMS = [
  'JIRA',
  'CONFLUENCE',
  'TEAMWORK_GRAPH',
  'EXTERNAL',
] as const;
export const MappingExternalSystem = z.enum(MAPPING_EXTERNAL_SYSTEMS);
export type MappingExternalSystem = z.infer<typeof MappingExternalSystem>;

export const EXTERNAL_REF_TYPES = [
  'JIRA_FIELD_VALUE',
  'JIRA_ISSUE',
  'JIRA_COMPONENT',
  'CONFLUENCE_PAGE',
  'GRAPH_ARI',
  'EXTERNAL_ID',
] as const;
export const ExternalRefType = z.enum(EXTERNAL_REF_TYPES);
export type ExternalRefType = z.infer<typeof ExternalRefType>;

export const SUBJECT_MAPPING_STATUSES = [
  'PENDING_REVIEW',
  'ACTIVE',
  'REJECTED',
  'SUPERSEDED',
  'RETIRED',
] as const;
export const SubjectMappingStatus = z.enum(SUBJECT_MAPPING_STATUSES);
export type SubjectMappingStatus = z.infer<typeof SubjectMappingStatus>;

export const MAPPING_CONFLICT_STATUSES = [
  'NONE',
  'CONFLICT_DETECTED',
  'CONFLICT_RESOLVED',
] as const;
export const MappingConflictStatus = z.enum(MAPPING_CONFLICT_STATUSES);
export type MappingConflictStatus = z.infer<typeof MappingConflictStatus>;

/** Origin of a suggestion; AI and fuzzy suggestions are candidates only (S05-DR-055). */
export const MAPPING_SUGGESTERS = ['AI', 'FUZZY_MATCH', 'USER', 'BINDING'] as const;
export const MappingSuggester = z.enum(MAPPING_SUGGESTERS);
export type MappingSuggester = z.infer<typeof MappingSuggester>;

// ---------------------------------------------------------------------------------------------
// Detail codes (design §4.3, P-05-04): carried as `CUSTOM:<code>` field errors or `details.code`
// under the S00 §10 top-level codes named here.

export const CONTEXT_VALIDATION_DETAIL_CODES = [
  'NO_RESULTS_MEANS_CLEAR_FORBIDDEN',
  'REQUIRED_SOURCE_NOT_AUTHORITATIVE',
  'FRESHNESS_UNSPECIFIED',
  'SOURCE_BOTH_PROHIBITED_AND_DECLARED',
  'CONTRACT_VERSION_CONFLICT',
  'SCHEMA_VERSION_CONFLICT',
  'ADAPTER_UNKNOWN',
  'SCHEMA_UNKNOWN',
  'DEFAULT_ON_REQUIRED_FACT',
  'CHECKPOINT_NOT_DECLARED',
  'FIELD_ID_INVALID',
  'TEMPLATE_UNKNOWN',
  'DISCOVERY_VARIABLES_MISMATCH',
  'RATIONALE_LENGTH',
] as const;
/** Detail codes under `VALIDATION_FAILED`. */
export type ContextValidationDetailCode = (typeof CONTEXT_VALIDATION_DETAIL_CODES)[number];

export const CONTEXT_PRECONDITION_DETAIL_CODES = [
  'CONTRACT_HASH_MISMATCH',
  'FIXTURE_ADAPTER_IN_LIVE',
  'PRINCIPAL_NOT_PERMITTED',
  'SNAPSHOT_NOT_ELIGIBLE',
  'DISCOVERY_TICKET_EXPIRED',
  'GRAPH_DISABLED',
  'SOURCE_NOT_BACKGROUND_ELIGIBLE',
] as const;
/** Detail codes under `PRECONDITION_FAILED`. */
export type ContextPreconditionDetailCode = (typeof CONTEXT_PRECONDITION_DETAIL_CODES)[number];
