import type { QualificationDisposition, QualificationSubjectKind } from '../enums.js';
import type { DispositionCheck, DispositionRequest } from '../runtime/ports.js';
import type { DispositionInput, DispositionOutcome, StoredDecision } from './disposition.js';
import type { ProcedurePolicyRead } from './policy.js';

/*
 * The qualification policy engine port (D-24): the core `qualification` module persists, locks and
 * audits; the industry module (`packages/industry-manufacturing`) supplies the pure semantics and
 * is wired in by the composition root only. Every method is pure and deterministic.
 */

/** One resolved dimension of the execution's scope, as the context snapshot names it. */
export type ExecutionScopeDimension = {
  readonly dimension: string;
  readonly canonicalKind: string;
  readonly canonicalId: string;
};

/** The scope identity of a set of dimensions (S13-DR-002) and its denormalized columns. */
export type ScopeIdentity = {
  readonly identityKey: string;
  readonly supplierLegalEntityId: string | null;
  readonly supplierSiteId: string | null;
  readonly receivingPlantId: string | null;
  readonly subjectKind: QualificationSubjectKind;
  readonly subjectId: string | null;
  readonly subjectRevision: string | null;
};

/** What the pinned IR says about one runtime decision: its route's permitted dispositions. */
export type QualificationDecisionView = {
  readonly route: string;
  readonly permittedDispositions: readonly QualificationDisposition[];
  /** The IR qualification scope's subject kind; `null` when the procedure declares no scope. */
  readonly subjectKind: QualificationSubjectKind | null;
};

/** A diagnostic the publication check returns to S06/S09 (design §12 P11). */
export type QualificationPublicationDiagnostic = {
  readonly code:
    | 'QUALIFICATION_AUTHORITY_MISSING'
    | 'QUALIFICATION_CONSUMING_PROCESS_MISSING'
    | 'QUALIFICATION_EXTERNAL_AUTHORITY_DISABLED'
    | 'QUALIFICATION_POLICY_UNSUPPORTED';
  readonly severity: 'ERROR' | 'WARNING';
  /** JSON pointer into the IR. */
  readonly path: string;
  readonly messageKey: `pos.${string}`;
};

export type QualificationPolicyEngine = {
  /** e.g. `industry/manufacturing`. */
  readonly key: string;
  readonly version: string;
  /** Reads the qualification policy of a pinned procedure version's canonical IR (T13-014). */
  readProcedure(ir: unknown, procedureVersionId: string): ProcedurePolicyRead;
  /**
   * The pinned IR's outcome for a decision's matched rules and route (T13-018); `null` when the IR
   * has no such outcome, so the decision fails closed.
   */
  decisionView(
    ir: unknown,
    decision: { readonly matchedRuleIds: readonly string[]; readonly route: string },
  ): QualificationDecisionView | null;
  /**
   * The scope identity key of resolved dimensions; tenant-bound (S13-DR-002). `subjectKind` is the
   * IR scope's; without one the dimensions name it.
   */
  scopeIdentity(
    tenantId: string,
    dimensions: readonly ExecutionScopeDimension[],
    subjectKind?: QualificationSubjectKind | null,
  ): ScopeIdentity;
  /** Every identity dimension is present: the scope is `RESOLVED`, otherwise it needs review. */
  identityComplete(identity: ScopeIdentity): boolean;
  /** The ordered disposition check (design §5.6, T13-015). */
  checkDisposition(input: DispositionInput): DispositionOutcome;
  /** `QualificationGateway` semantics over a record written in the same transaction (T13-016). */
  revalidate(stored: StoredDecision | null, request: DispositionRequest): DispositionCheck;
  /** BND-001 publication check (T13-023). */
  publicationCheck(
    ir: unknown,
    options: { readonly externalAuthorityEnabled: boolean },
  ): readonly QualificationPublicationDiagnostic[];
};
