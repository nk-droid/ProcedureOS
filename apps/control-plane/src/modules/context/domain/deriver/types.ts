import type {
  AccessContext,
  CanonicalKey,
  ContextSourceSystem,
  CoverageState,
  DomainValue,
  FieldValueState,
  InclusionResult,
  Instant,
  JsonValue,
  MappingResolutionState,
  ProvenanceClass,
  QueryMethod,
  SmpId,
  SourceRef,
  VerificationStatus,
} from '@procedureos/contracts';

/** A record's scope value after identity resolution at evaluation time (IF-17, S05-DR-056). */
export type ResolvedScopeValue = {
  readonly external: string | null;
  readonly canonical: string | null;
  readonly state: MappingResolutionState;
  readonly mappingIds?: readonly SmpId[];
};

/** One record a source returned, mapped and identity-resolved before derivation. */
export type DerivationRecord = {
  readonly objectKey: CanonicalKey;
  readonly version: string | null;
  /** Read or confirmed by an authoritative adapter in this resolution. */
  readonly verified: boolean;
  readonly provenance: ProvenanceClass;
  readonly queryMethod: QueryMethod;
  readonly discoveredVia?: 'TEAMWORK_GRAPH';
  /** Domain fields after field mapping; `null` when the value did not map (DOMAIN_VALUE_UNMAPPED). */
  readonly fields: Readonly<Record<string, DomainValue>>;
  /** Keyed by the profile's `recordScopeField`. */
  readonly scopeValues: Readonly<Record<string, ResolvedScopeValue>>;
};

/** What one contract source contributed: its coverage, freshness and records. */
export type SourceEvidence = {
  readonly sourceKey: string;
  readonly system: ContextSourceSystem;
  readonly accessContext: AccessContext;
  readonly checkedAt: Instant;
  readonly coverage: CoverageState;
  /** Coverage reasons, unsuffixed (design §5.2). */
  readonly reasons: readonly string[];
  /** `checkedAt + maxAgeSeconds`; `null` when no bound applies, which never counts as fresh. */
  readonly freshUntil: Instant | null;
  readonly unverifiableCandidates: number;
  readonly records: readonly DerivationRecord[];
};

/** A field before gating, with what the gate needs to decide. */
export type DerivedField = {
  readonly value: JsonValue | null;
  readonly valueState: FieldValueState;
  readonly reasons: readonly string[];
  readonly provenanceClass: ProvenanceClass;
  readonly verificationStatus: VerificationStatus;
  readonly queryMethods: readonly QueryMethod[];
  readonly discoveryMethods: readonly QueryMethod[];
  readonly sourceRefs: readonly SourceRef[];
  readonly inclusion: readonly InclusionResult[];
  /** Records establishing a `true` (filter TRUE and APPLICABLE). */
  readonly supporting: readonly DerivationRecord[];
  /** Per source: records whose filter or applicability stayed unresolved. */
  readonly unresolvedBySource: Readonly<Record<string, number>>;
};
