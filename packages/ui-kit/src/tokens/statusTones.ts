import { CANONICAL_ENUMS } from '@procedureos/contracts';
import type {
  AccessContext,
  CanonicalEnumName,
  ChangeReviewStatus,
  CoverageState,
  DataOrigin,
  DeviationStatus,
  EvidenceAcceptance,
  EvidenceVerificationMethod,
  ExecutionState,
  ExternalApplicationStatus,
  FindingApplicability,
  FindingContainment,
  FindingCorrectiveAction,
  FindingDisposition,
  FindingEffectiveness,
  HoldStatus,
  ImpactOutcome,
  IntegrationJobStatus,
  ObligationStatus,
  ProcedureLifecycleState,
  ProvenanceClass,
  QualificationDisposition,
  QueryMethod,
  StepState,
  VerificationStatus,
  WaiverStatus,
} from '@procedureos/contracts';

/**
 * Centralized status tone map (S17-DR-058, design §2.4). Every status renders icon + text, never
 * color alone; this table is the only place a status value picks a tone. Execution and step
 * completion are neutral everywhere (DD-17-08, DEM-011). No status value is `success`: green is
 * reserved for a `QUALIFIED` disposition that passes the full S17-DR-032 predicate
 * (`selectDispositionTone`), so a page with a restricted qualification shows no green marker
 * anywhere (S17-AC-008).
 */
export type Tone = 'neutral' | 'information' | 'success' | 'warning' | 'danger' | 'discovery';

/** Glyph names; `tokens/statusIcons.ts` maps them to Atlaskit icons. */
export type StatusIcon =
  | 'success'
  | 'warning'
  | 'error'
  | 'information'
  | 'complete'
  | 'inProgress'
  | 'pending'
  | 'locked'
  | 'blocked'
  | 'paused'
  | 'cancelled'
  | 'draft'
  | 'skipped'
  | 'unknown'
  | 'archived'
  | 'notStarted'
  | 'review'
  | 'sample'
  | 'sandbox'
  | 'history'
  | 'live';

export type StatusToneSpec = { readonly tone: Tone; readonly icon: StatusIcon };

/** Restriction status proposed by S13 (design §3.4); not yet a canonical enum in contracts. */
export const RESTRICTION_STATUSES = [
  'ACTIVE',
  'SATISFIED',
  'BREACHED',
  'EXPIRED',
  'SUPERSEDED',
] as const;
export type RestrictionStatus = (typeof RESTRICTION_STATUSES)[number];

/** The value set behind each status domain. */
export type StatusDomainValues = {
  execution: ExecutionState;
  step: StepState;
  disposition: QualificationDisposition;
  obligation: ObligationStatus;
  evidenceAcceptance: EvidenceAcceptance;
  evidenceMethod: EvidenceVerificationMethod;
  hold: HoldStatus;
  changeReview: ChangeReviewStatus;
  impact: ImpactOutcome;
  integrationJob: IntegrationJobStatus;
  coverage: CoverageState;
  external: ExternalApplicationStatus;
  deviation: DeviationStatus;
  waiver: WaiverStatus;
  procedureLifecycle: ProcedureLifecycleState;
  dataOrigin: DataOrigin;
  restriction: RestrictionStatus;
  findingDisposition: FindingDisposition;
  findingContainment: FindingContainment;
  findingCorrectiveAction: FindingCorrectiveAction;
  findingEffectiveness: FindingEffectiveness;
  findingApplicability: FindingApplicability;
  queryMethod: QueryMethod;
  verificationStatus: VerificationStatus;
  provenanceClass: ProvenanceClass;
  accessContext: AccessContext;
};

export type StatusDomain = keyof StatusDomainValues;

/** Message key for a known status value: `pos.status.<domain>.<VALUE>`. */
export type StatusMessageKey = {
  [D in StatusDomain]: `pos.status.${D}.${StatusDomainValues[D]}`;
}[StatusDomain];

/** Canonical enum (S00 §9) behind each domain; `null` marks a proposed enum not yet in contracts. */
export const STATUS_DOMAIN_ENUMS: Readonly<Record<StatusDomain, CanonicalEnumName | null>> = {
  execution: 'ExecutionState',
  step: 'StepState',
  disposition: 'QualificationDisposition',
  obligation: 'ObligationStatus',
  evidenceAcceptance: 'EvidenceAcceptance',
  evidenceMethod: 'EvidenceVerificationMethod',
  hold: 'HoldStatus',
  changeReview: 'ChangeReviewStatus',
  impact: 'ImpactOutcome',
  integrationJob: 'IntegrationJobStatus',
  coverage: 'CoverageState',
  external: 'ExternalApplicationStatus',
  deviation: 'DeviationStatus',
  waiver: 'WaiverStatus',
  procedureLifecycle: 'ProcedureLifecycleState',
  dataOrigin: 'DataOrigin',
  restriction: null,
  findingDisposition: 'FindingDisposition',
  findingContainment: 'FindingContainment',
  findingCorrectiveAction: 'FindingCorrectiveAction',
  findingEffectiveness: 'FindingEffectiveness',
  findingApplicability: 'FindingApplicability',
  queryMethod: 'QueryMethod',
  verificationStatus: 'VerificationStatus',
  provenanceClass: 'ProvenanceClass',
  accessContext: 'AccessContext',
};

export const STATUS_DOMAINS = Object.keys(STATUS_DOMAIN_ENUMS) as readonly StatusDomain[];

/** Every value a domain can take, from contracts where the enum is canonical. */
export function statusDomainValues(domain: StatusDomain): readonly string[] {
  const enumName = STATUS_DOMAIN_ENUMS[domain];
  return enumName === null ? RESTRICTION_STATUSES : CANONICAL_ENUMS[enumName];
}

const spec = (tone: Tone, icon: StatusIcon): StatusToneSpec => ({ tone, icon });

export const STATUS_TONES: {
  readonly [D in StatusDomain]: Readonly<Record<StatusDomainValues[D], StatusToneSpec>>;
} = {
  // executionTone (design §5.7.3): COMPLETED is neutral, never success.
  execution: {
    DRAFT: spec('neutral', 'draft'),
    READY: spec('neutral', 'notStarted'),
    RUNNING: spec('neutral', 'inProgress'),
    WAITING: spec('neutral', 'pending'),
    BLOCKED: spec('danger', 'blocked'),
    PAUSED: spec('neutral', 'paused'),
    COMPLETED: spec('neutral', 'complete'),
    COMPLETED_WITH_EXCEPTION: spec('warning', 'warning'),
    FAILED: spec('danger', 'error'),
    CANCELLED: spec('neutral', 'cancelled'),
    TERMINATED: spec('danger', 'error'),
  },
  step: {
    LOCKED: spec('neutral', 'locked'),
    READY: spec('information', 'notStarted'),
    ASSIGNED: spec('information', 'notStarted'),
    IN_PROGRESS: spec('information', 'inProgress'),
    WAITING_APPROVAL: spec('information', 'pending'),
    WAITING_EXTERNAL: spec('information', 'pending'),
    COMPLETED: spec('neutral', 'complete'),
    SKIPPED: spec('neutral', 'skipped'),
    WAIVED: spec('warning', 'warning'),
    BLOCKED: spec('danger', 'blocked'),
    FAILED: spec('danger', 'error'),
    CANCELLED: spec('neutral', 'cancelled'),
  },
  // Static tones only; success requires the full S17-DR-032 predicate (selectDispositionTone).
  disposition: {
    PENDING: spec('neutral', 'pending'),
    QUALIFIED: spec('neutral', 'complete'),
    QUALIFIED_WITH_RESTRICTIONS: spec('warning', 'warning'),
    ON_HOLD: spec('danger', 'blocked'),
    SUSPENDED: spec('danger', 'error'),
    EXPIRED: spec('danger', 'error'),
    REVOKED: spec('danger', 'error'),
  },
  obligation: {
    ACTIVE: spec('information', 'inProgress'),
    SATISFIED: spec('neutral', 'complete'),
    REQUIRES_REVIEW: spec('warning', 'review'),
    WAIVED: spec('warning', 'warning'),
    RETIRED: spec('neutral', 'archived'),
    BREACHED: spec('danger', 'error'),
    TRANSFERRED: spec('neutral', 'skipped'),
  },
  evidenceAcceptance: {
    PENDING: spec('neutral', 'pending'),
    ACCEPTED: spec('neutral', 'complete'),
    REJECTED: spec('danger', 'error'),
    INVALIDATED: spec('danger', 'cancelled'),
  },
  evidenceMethod: {
    SUBMITTED_UNVERIFIED: spec('neutral', 'pending'),
    HUMAN_ATTESTED: spec('information', 'review'),
    SOURCE_CONFIRMED: spec('information', 'information'),
    NOT_VERIFIABLE_BY_CONFIGURED_METHOD: spec('warning', 'warning'),
  },
  hold: {
    ACTIVE: spec('danger', 'blocked'),
    RELEASED: spec('neutral', 'complete'),
    SUPERSEDED: spec('neutral', 'archived'),
  },
  changeReview: {
    UNASSESSED: spec('neutral', 'notStarted'),
    IN_TRIAGE: spec('information', 'inProgress'),
    CLASSIFIED: spec('information', 'review'),
    DRAFT_IN_PROGRESS: spec('information', 'draft'),
    PUBLISHED: spec('neutral', 'complete'),
    CLOSED_NO_ACTION: spec('neutral', 'archived'),
    CLOSED: spec('neutral', 'archived'),
  },
  impact: {
    UNCHANGED: spec('neutral', 'complete'),
    AFFECTED: spec('warning', 'warning'),
    UNABLE_TO_DETERMINE: spec('warning', 'unknown'),
  },
  integrationJob: {
    INTENT_RECORDED: spec('neutral', 'pending'),
    DISPATCHED: spec('information', 'inProgress'),
    SUCCEEDED: spec('neutral', 'complete'),
    FAILED_RETRYABLE: spec('warning', 'warning'),
    FAILED_PERMANENT: spec('danger', 'error'),
    UNKNOWN: spec('warning', 'unknown'),
    RECONCILED: spec('neutral', 'complete'),
    DEAD_LETTERED: spec('danger', 'error'),
  },
  // Complete coverage is information, not success: coverage never implies completeness.
  coverage: {
    COMPLETE_WITHIN_DECLARED_SCOPE: spec('information', 'information'),
    PARTIAL: spec('warning', 'warning'),
    UNAVAILABLE: spec('warning', 'error'),
    ACCESS_LIMITED: spec('warning', 'locked'),
    UNSUPPORTED: spec('warning', 'warning'),
    UNKNOWN: spec('warning', 'unknown'),
  },
  external: {
    NOT_APPLICABLE: spec('neutral', 'skipped'),
    PENDING: spec('warning', 'pending'),
    ACKNOWLEDGED: spec('neutral', 'complete'),
    FAILED: spec('danger', 'error'),
    UNKNOWN: spec('warning', 'unknown'),
  },
  deviation: {
    OPEN: spec('warning', 'warning'),
    IN_REVIEW: spec('information', 'review'),
    CONTAINED: spec('information', 'inProgress'),
    RESOLVED: spec('neutral', 'complete'),
    CLOSED: spec('neutral', 'archived'),
    REJECTED: spec('neutral', 'cancelled'),
  },
  waiver: {
    REQUESTED: spec('information', 'pending'),
    APPROVED: spec('information', 'complete'),
    REJECTED: spec('neutral', 'cancelled'),
    EXPIRED: spec('warning', 'warning'),
    REVOKED: spec('warning', 'cancelled'),
  },
  procedureLifecycle: {
    DRAFT: spec('neutral', 'draft'),
    IN_REVIEW: spec('information', 'review'),
    APPROVED: spec('information', 'complete'),
    PUBLISHED: spec('information', 'complete'),
    SUPERSEDED: spec('neutral', 'archived'),
    SUSPENDED: spec('warning', 'paused'),
    RETIRED: spec('neutral', 'archived'),
  },
  // RETROSPECTIVE and SYNTHETIC differ in tone, glyph and text (T17-009 edge case).
  dataOrigin: {
    LIVE: spec('neutral', 'live'),
    SYNTHETIC: spec('discovery', 'sample'),
    SANDBOX: spec('warning', 'sandbox'),
    RETROSPECTIVE: spec('information', 'history'),
  },
  restriction: {
    ACTIVE: spec('warning', 'warning'),
    SATISFIED: spec('neutral', 'complete'),
    BREACHED: spec('danger', 'error'),
    EXPIRED: spec('neutral', 'archived'),
    SUPERSEDED: spec('neutral', 'archived'),
  },
  findingDisposition: {
    OPEN: spec('warning', 'warning'),
    DISPOSITIONED: spec('information', 'review'),
    CLOSED: spec('neutral', 'complete'),
  },
  findingContainment: {
    NOT_STARTED: spec('warning', 'notStarted'),
    IN_PROGRESS: spec('information', 'inProgress'),
    CONTAINED: spec('neutral', 'complete'),
    FAILED: spec('danger', 'error'),
  },
  findingCorrectiveAction: {
    NOT_STARTED: spec('warning', 'notStarted'),
    IN_PROGRESS: spec('information', 'inProgress'),
    IMPLEMENTED: spec('neutral', 'complete'),
  },
  findingEffectiveness: {
    NOT_REQUIRED: spec('neutral', 'skipped'),
    PENDING_VERIFICATION: spec('warning', 'pending'),
    VERIFIED_EFFECTIVE: spec('neutral', 'complete'),
    VERIFIED_INEFFECTIVE: spec('danger', 'error'),
  },
  findingApplicability: {
    APPLICABLE: spec('information', 'information'),
    NOT_APPLICABLE: spec('neutral', 'skipped'),
    UNRESOLVED: spec('warning', 'unknown'),
  },
  // Provenance chips (CTX-005–007): how a fact was retrieved, verified and by whose access.
  queryMethod: {
    TEAMWORK_GRAPH: spec('neutral', 'live'),
    DIRECT_SOURCE_API: spec('neutral', 'information'),
    HUMAN_PROVIDED: spec('information', 'review'),
    OFFLINE_FIXTURE: spec('discovery', 'sample'),
  },
  verificationStatus: {
    VERIFIED_BY_AUTHORITATIVE_SOURCE: spec('neutral', 'complete'),
    DISCOVERED_UNVERIFIED: spec('warning', 'warning'),
    HUMAN_ASSERTED: spec('information', 'review'),
    NOT_VERIFIABLE: spec('warning', 'unknown'),
  },
  provenanceClass: {
    AUTHORITATIVE_SOURCE: spec('neutral', 'complete'),
    USER_PROVIDED: spec('information', 'review'),
    DERIVED: spec('neutral', 'information'),
    AI_SUGGESTION: spec('discovery', 'sample'),
    UNVERIFIED_EXTERNAL: spec('warning', 'warning'),
  },
  accessContext: {
    INVOKING_USER: spec('neutral', 'review'),
    APP_SERVICE_PRINCIPAL: spec('neutral', 'locked'),
    SANDBOX_USER: spec('discovery', 'sandbox'),
  },
};

/** The six authority-boundary copy variants (design §5.7.4, S17-DR-045). */
export type AuthorityVariant =
  | 'INTERNAL_ONLY'
  | 'EXTERNAL_PENDING'
  | 'EXTERNAL_CONFIRMED'
  | 'EXTERNAL_FAILED'
  | 'EXTERNAL_UNKNOWN'
  | 'NOT_APPLICABLE';

/** External confirmation is a fact about another system, not qualification success: neutral. */
export const AUTHORITY_TONES: Readonly<Record<AuthorityVariant, StatusToneSpec>> = {
  INTERNAL_ONLY: spec('information', 'information'),
  EXTERNAL_PENDING: spec('warning', 'pending'),
  EXTERNAL_CONFIRMED: spec('neutral', 'complete'),
  EXTERNAL_FAILED: spec('danger', 'error'),
  EXTERNAL_UNKNOWN: spec('warning', 'unknown'),
  NOT_APPLICABLE: spec('neutral', 'skipped'),
};

/** Default glyph when a tone is chosen by a selector rather than by a status value. */
export const TONE_ICONS: Readonly<Record<Tone, StatusIcon>> = {
  neutral: 'complete',
  information: 'information',
  success: 'success',
  warning: 'warning',
  danger: 'error',
  discovery: 'information',
};

export type ResolvedStatus =
  | {
      readonly known: true;
      readonly tone: Tone;
      readonly icon: StatusIcon;
      readonly messageKey: StatusMessageKey;
    }
  | { readonly known: false; readonly tone: 'neutral'; readonly icon: 'unknown' };

/**
 * Looks a value up in its domain. Values from a newer server resolve to `known: false` and render
 * as a neutral "Unrecognized status" (E-21, additive contracts S00 §8.10).
 */
export function resolveStatus(domain: StatusDomain, value: string): ResolvedStatus {
  const table: Readonly<Record<string, StatusToneSpec>> = STATUS_TONES[domain];
  const found = Object.hasOwn(table, value) ? table[value] : undefined;
  if (found === undefined) return { known: false, tone: 'neutral', icon: 'unknown' };
  return {
    known: true,
    tone: found.tone,
    icon: found.icon,
    messageKey: `pos.status.${domain}.${value}` as StatusMessageKey,
  };
}
