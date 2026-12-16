import { z } from 'zod';

/*
 * Proposed S09 enums (S09 design §3, S00 §19 additions). Each list is the closed vocabulary the
 * database CHECKs repeat.
 */

export const PROCEDURE_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const ProcedureStatus = z.enum(PROCEDURE_STATUSES);
export type ProcedureStatus = z.infer<typeof ProcedureStatus>;

/** Classification only; never a rule input (D-24). */
export const PROCEDURE_CRITICALITIES = ['LOW', 'STANDARD', 'HIGH', 'CRITICAL'] as const;
export const ProcedureCriticality = z.enum(PROCEDURE_CRITICALITIES);
export type ProcedureCriticality = z.infer<typeof ProcedureCriticality>;

export const DRAFT_STATUSES = [
  'OPEN',
  'LOCKED_IN_REVIEW',
  'CLOSED_PUBLISHED',
  'ABANDONED',
] as const;
export const DraftStatus = z.enum(DRAFT_STATUSES);
export type DraftStatus = z.infer<typeof DraftStatus>;

export const DRAFT_ORIGINS = [
  'MANUAL',
  'TEMPLATE',
  'EXTRACTION',
  'CHANGE_REVIEW',
  'NEW_VERSION',
  'AGENT_DRAFT',
  'IMPORT',
] as const;
export const DraftOrigin = z.enum(DRAFT_ORIGINS);
export type DraftOrigin = z.infer<typeof DraftOrigin>;

export const SAVE_KINDS = [
  'AUTOSAVE',
  'EXPLICIT',
  'CHECKPOINT',
  'MERGE',
  'RECOVERY',
  'SYSTEM',
] as const;
export const SaveKind = z.enum(SAVE_KINDS);
export type SaveKind = z.infer<typeof SaveKind>;

/** Kinds of a retained draft revision (§3.3); `SUBMISSION` is the state a reviewer sees. */
export const DRAFT_REVISION_KINDS = [
  'EXPLICIT',
  'CHECKPOINT',
  'MERGE',
  'RECOVERY',
  'SYSTEM',
  'SUBMISSION',
] as const;
export const DraftRevisionKind = z.enum(DRAFT_REVISION_KINDS);
export type DraftRevisionKind = z.infer<typeof DraftRevisionKind>;

/** S09-DR-031; `GATE_SOURCE_DRIFT` is R2. */
export const PUBLICATION_GATE_CODES = [
  'GATE_DIAGNOSTICS_ERRORS',
  'GATE_TESTS_FAILING',
  'GATE_TESTS_STALE',
  'GATE_TESTS_MISSING_FIXTURE_CLASS',
  'GATE_TESTS_BELOW_MINIMUM',
  'GATE_COVERAGE_BELOW_MIN',
  'GATE_UNRESOLVED_MATERIAL_CLAUSES',
  'GATE_APPROVALS_INSUFFICIENT',
  'GATE_CHANGES_REQUESTED',
  'GATE_DEPENDENCY_UNRESOLVED',
  'GATE_DEPENDENCY_NOT_PUBLISHED',
  'GATE_CANDIDATE_HASH_MISMATCH',
  'GATE_BASE_VERSION_OUTDATED',
  'GATE_EFFECTIVITY_INVALID',
  'GATE_IR_SCHEMA_UNSUPPORTED',
  'GATE_SOD_PUBLISHER_CONTRIBUTOR',
  'GATE_SOURCE_DRIFT',
] as const;
export const PublicationGateCode = z.enum(PUBLICATION_GATE_CODES);
export type PublicationGateCode = z.infer<typeof PublicationGateCode>;

export const GATE_STATUSES = ['PASS', 'FAIL', 'WARN', 'UNKNOWN'] as const;
export const GateStatus = z.enum(GATE_STATUSES);
export type GateStatus = z.infer<typeof GateStatus>;

/** S09-DR-061; the sandbox that uses them is deferred, the policy shape names them. */
export const TEST_FIXTURE_CLASSES = [
  'KNOWN_STANDARD',
  'KNOWN_ADVERSE',
  'UNKNOWN',
  'STALE',
  'CONFLICT',
  'OUT_OF_SCOPE',
  'NON_WAIVABLE_BLOCKER',
  'FAILURE_INJECTION',
  'REGRESSION',
  'CUSTOM',
] as const;
export const TestFixtureClass = z.enum(TEST_FIXTURE_CLASSES);
export type TestFixtureClass = z.infer<typeof TestFixtureClass>;

export const REVIEW_STATUSES = ['PENDING', 'DECIDED', 'WITHDRAWN', 'SUPERSEDED'] as const;
export const ReviewStatus = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof ReviewStatus>;

export const APPROVAL_INDEPENDENCE = ['INDEPENDENT', 'CONTRIBUTOR'] as const;
export const ApprovalIndependence = z.enum(APPROVAL_INDEPENDENCE);
export type ApprovalIndependence = z.infer<typeof ApprovalIndependence>;

export const SIGNATURE_STATUSES = ['SIGNED', 'UNSIGNED_NO_KEY'] as const;
export const SignatureStatus = z.enum(SIGNATURE_STATUSES);
export type SignatureStatus = z.infer<typeof SignatureStatus>;

export const INTEGRITY_STATUSES = ['UNVERIFIED', 'VERIFIED', 'INTEGRITY_FAILED'] as const;
export const IntegrityStatus = z.enum(INTEGRITY_STATUSES);
export type IntegrityStatus = z.infer<typeof IntegrityStatus>;

export const RETURNED_REASONS = ['CHANGES_REQUESTED', 'REJECTED', 'WITHDRAWN'] as const;
export const ReturnedReason = z.enum(RETURNED_REASONS);
export type ReturnedReason = z.infer<typeof ReturnedReason>;

/** The six lifecycle events of S09 plus the proposed catalog events. */
export const PROCEDURE_AGGREGATE = 'procedure';
export const PROCEDURE_DRAFT_AGGREGATE = 'procedure_draft';
export const PROCEDURE_VERSION_AGGREGATE = 'procedure_version';
