import type {
  AuthzFacts,
  EvidenceCheckResult,
  EvidenceContractDefinitionV1,
  EvidenceVerificationMethod,
  ExecutionObligationView,
  ExecutionState,
  Instant,
  PrefixedId,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';

/**
 * What the evidence module needs from the runtime (IF-28/IF-29), as one read. The composition root
 * adapts S10's repositories to it; this module imports no other module's internals (R-DEP-01).
 * Everything here is trusted server state: nothing is taken from the command payload.
 */
export type EvidenceRunView = {
  readonly runId: PrefixedId<'run'>;
  readonly procedureId: PrefixedId<'prc'>;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly state: ExecutionState;
  readonly dataOrigin: 'LIVE' | 'SYNTHETIC';
  readonly namespace: string | null;
  /** The run's current decision and obligation revisions (CDR-011). */
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly requesterAccountId: string | null;
  /** The run's value for each scope dimension it has resolved; absent dimensions are unresolved. */
  readonly scopeDimensions: Readonly<Record<string, string>>;
  /** The run's applicable source finding references (`jira:issue:<id>`), when its context holds them. */
  readonly sourceFindingIds?: readonly string[];
  readonly obligation: ExecutionObligationView;
};

/** A run's obligations as the required-evidence read model needs them. */
export type EvidenceRunObligations = {
  readonly executionRevision: number;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  /**
   * Obligations the current decision activates that are still open (`ACTIVE`, `REQUIRES_REVIEW`)
   * and carry an evidence contract. An obligation the current decision does not activate is not
   * here: evidence for an inapplicable branch is never listed (S12-AC-037).
   */
  readonly open: readonly EvidenceRunView[];
  readonly resolved: readonly {
    readonly obligationId: PrefixedId<'obl'>;
    readonly obligationKey: string;
    readonly status: string;
  }[];
};

export type EvidenceRunReader = {
  /**
   * Authorization facts of the run (`EXECUTION`) or of one of its steps (`STEP`), for S9; `null`
   * when the tenant has no such run or step. The S9 stage evaluates `evidence.submit` and
   * `execution.read` against these, so they come from trusted runtime state only.
   */
  authzFacts(
    tx: Tx,
    ctx: TrustedContext,
    target:
      | { readonly kind: 'EXECUTION'; readonly runId: PrefixedId<'run'> }
      | {
          readonly kind: 'STEP';
          readonly runId: PrefixedId<'run'>;
          readonly stepId: PrefixedId<'stp'>;
        },
  ): Promise<AuthzFacts | null>;
  /** `null` when the run is not in the transaction's tenant. */
  listObligations(
    tx: Tx,
    tenantId: TenantId,
    runId: PrefixedId<'run'>,
  ): Promise<EvidenceRunObligations | null>;
  /** The run and one of its obligations; `null` when either is not in the transaction's tenant. */
  getObligation(
    tx: Tx,
    tenantId: TenantId,
    runId: PrefixedId<'run'>,
    obligationId: PrefixedId<'obl'>,
  ): Promise<EvidenceRunView | null>;
};

/**
 * Where a contract definition comes from when it has not been registered yet: the pinned
 * procedure version's artifact. Returns `null` when the version does not declare the contract.
 */
export type EvidenceContractSource = {
  load(
    tx: Tx,
    tenantId: TenantId,
    procedureVersionId: PrefixedId<'pv'>,
    ref: string,
  ): Promise<EvidenceContractDefinitionV1 | null>;
  /**
   * Fields the definition keeps opaque (`json`) that the authored contract says are lists or
   * objects, by field name. `null` when the source cannot tell.
   */
  shapes?(
    tx: Tx,
    tenantId: TenantId,
    procedureVersionId: PrefixedId<'pv'>,
    ref: string,
  ): Promise<Readonly<Record<string, 'list' | 'objectList' | 'object'>> | null>;
};

/** Outcome of one verifier run (design §4.4); verifiers are side-effect free and return `UNABLE` when unsure. */
export type VerificationResult = {
  readonly method: EvidenceVerificationMethod;
  readonly outcome: 'CONFIRMED' | 'CONTRADICTED' | 'NOT_FOUND' | 'UNABLE';
  readonly checks: Partial<
    Record<'schema' | 'applicability' | 'freshness' | 'integrity', EvidenceCheckResult>
  >;
  readonly reasonCodes: readonly string[];
  readonly authoritative: boolean;
  readonly source?: {
    readonly sourceSystem: string;
    readonly sourceObjectId: string;
    readonly versionMarker: string;
    readonly checkedAt: string;
    readonly queryMethod: 'DIRECT_SOURCE_API' | 'OFFLINE_FIXTURE';
  };
};

export type EvidenceVerifier = {
  readonly key: string;
  readonly version: string;
  readonly methods: readonly EvidenceVerificationMethod[];
  verify(
    ctx: TrustedContext,
    evidence: {
      readonly evidenceId: string;
      readonly evidenceType: string;
      readonly reference: unknown;
    },
    contractRef: string,
  ): Promise<VerificationResult>;
};

export type EvidenceVerifierRegistry = {
  get(key: string): EvidenceVerifier | undefined;
};

/** The slice of S03 (IF-09) assessment needs beyond the command's permission check. */
export type EvidenceAuthorization = {
  /** Whether `accountId` currently holds `roleKey` through a role mapping (the contract's reviewer role). */
  hasRoleMapping(
    ctx: TrustedContext,
    accountId: string,
    roleKey: string,
    at: Instant,
    tx: Tx,
  ): Promise<boolean>;
};
