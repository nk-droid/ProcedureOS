import type { Instant } from '@procedureos/contracts';
import type {
  ExecutionOutcomeView,
  ExternalApplicationView,
  HoldsRegion,
  OperationalHoldView,
  QualificationScopeView,
  QualificationStatusView,
  QualityFindingView,
  RestrictionView,
} from '../views/qualification.js';

/*
 * Display-ready fixtures for stories and tests, modelled on the demo scenarios (F-NORMAL,
 * F-ADVERSE, F-UNKNOWN, RUN-HISTORICAL). Server message keys resolve via `STORY_MESSAGES_EN`.
 */

const at = (iso: string): Instant => iso as Instant;

/** Fixed reference time so relative text and warning windows are deterministic. */
export const NOW = at('2026-12-16T09:30:00.000Z');

export const SCOPE_RESOLVED: QualificationScopeView = {
  scopeVersionId: 'qsv_01JF3Z8K2Q9W4X7Y6V5T3R1N0M',
  supplier: { id: 'sup_acme', label: 'Acme Castings' },
  supplierSite: { id: 'site_brno', label: 'Brno foundry' },
  receivingPlant: { id: 'plant_ulm', label: 'Ulm assembly' },
  subjectKind: 'COMPONENT_REVISION',
  subject: { id: 'part_hb200', label: 'HB-200 housing', revision: 'C' },
};

export const SCOPE_UNRESOLVED: QualificationScopeView = {
  ...SCOPE_RESOLVED,
  supplierSite: 'UNRESOLVED',
  subject: 'UNRESOLVED',
};

export const RESTRICTION_VOLUME: RestrictionView = {
  restrictionId: 'qrs_volume',
  kind: { messageKey: 'pos.fixture.restriction.volumeLimit' },
  description: {
    messageKey: 'pos.fixture.restriction.volumeLimitBody',
    params: { units: 500, capa: 'CAPA-88' },
  },
  owner: { kind: 'ROLE', displayName: 'Supplier quality engineer' },
  validUntil: at('2027-03-31T00:00:00.000Z'),
  status: 'ACTIVE',
};

export const RESTRICTION_INSPECTION: RestrictionView = {
  restrictionId: 'qrs_inspection',
  kind: { messageKey: 'pos.fixture.restriction.extraInspection' },
  description: { messageKey: 'pos.fixture.restriction.extraInspectionBody' },
  owner: { kind: 'PERSON', displayName: 'Dana Novak' },
  status: 'ACTIVE',
};

export const FINDING_NCR_204: QualityFindingView = {
  findingId: 'qfd_ncr204',
  displayKey: 'NCR-204',
  title: 'Porosity in HB-200 housing wall',
  disposition: 'DISPOSITIONED',
  containment: 'CONTAINED',
  correctiveAction: 'IN_PROGRESS',
  effectiveness: 'PENDING_VERIFICATION',
  applicability: 'APPLICABLE',
  applicabilityReason: { messageKey: 'pos.fixture.finding.applicableReason' },
};

/** Jira action closed while effectiveness is still pending: never summarized as "Closed". */
export const FINDING_CAPA_88: QualityFindingView = {
  findingId: 'qfd_capa88',
  displayKey: 'CAPA-88',
  title: 'Revise the degassing procedure',
  disposition: 'CLOSED',
  containment: 'CONTAINED',
  correctiveAction: 'IMPLEMENTED',
  effectiveness: 'PENDING_VERIFICATION',
  applicability: 'APPLICABLE',
  correctiveActionIssue: { issueKey: 'QA-88', statusName: 'Done', statusCategory: 'DONE' },
};

export const EXTERNAL_ACKNOWLEDGED: ExternalApplicationView = {
  status: 'ACKNOWLEDGED',
  targetSystemLabel: 'SAP S/4HANA',
  isReferenceAdapter: false,
  lastConfirmedAt: at('2026-12-15T14:05:00.000Z'),
};

export const EXTERNAL_PENDING: ExternalApplicationView = {
  status: 'PENDING',
  targetSystemLabel: 'SAP S/4HANA',
  isReferenceAdapter: false,
  lastAttemptAt: at('2026-12-16T09:10:00.000Z'),
};

export const EXTERNAL_FAILED: ExternalApplicationView = {
  status: 'FAILED',
  targetSystemLabel: 'SAP S/4HANA',
  isReferenceAdapter: false,
  lastAttemptAt: at('2026-12-16T08:55:00.000Z'),
  failureCode: 'ADAPTER_REJECTED',
  failureReason: { messageKey: 'pos.fixture.external.failureReason' },
};

/** Reference adapter timeout (S17-AC-020). */
export const EXTERNAL_UNKNOWN_REFERENCE: ExternalApplicationView = {
  status: 'UNKNOWN',
  targetSystemLabel: 'Reference ERP simulator',
  isReferenceAdapter: true,
  lastAttemptAt: at('2026-12-16T09:12:00.000Z'),
};

/** F-NORMAL: qualified, nothing outstanding, internal record. */
export const QUALIFICATION_NORMAL: QualificationStatusView = {
  recordId: 'qrec_normal',
  scope: SCOPE_RESOLVED,
  disposition: 'QUALIFIED',
  validFrom: at('2026-06-01T00:00:00.000Z'),
  validUntil: at('2027-06-01T00:00:00.000Z'),
  restrictions: [],
  openFindings: [],
  authority: 'INTERNAL_RECORD',
  dataOrigin: 'SYNTHETIC',
  namespace: 'demo-acme',
};

/** F-ADVERSE: qualified with restrictions after NCR-204. */
export const QUALIFICATION_ADVERSE: QualificationStatusView = {
  ...QUALIFICATION_NORMAL,
  recordId: 'qrec_adverse',
  disposition: 'QUALIFIED_WITH_RESTRICTIONS',
  validUntil: at('2027-03-31T00:00:00.000Z'),
  restrictions: [RESTRICTION_VOLUME, RESTRICTION_INSPECTION],
  openFindings: [FINDING_NCR_204],
};

/** RUN-HISTORICAL's current qualification: restricted, NCR-204 and CAPA-88 open. */
export const QUALIFICATION_HISTORICAL: QualificationStatusView = {
  ...QUALIFICATION_ADVERSE,
  recordId: 'qrec_historical',
  openFindings: [FINDING_NCR_204, FINDING_CAPA_88],
  dataOrigin: 'RETROSPECTIVE',
  namespace: 'demo-retro',
};

export const QUALIFICATION_EXPIRING: QualificationStatusView = {
  ...QUALIFICATION_NORMAL,
  recordId: 'qrec_expiring',
  validUntil: at('2026-12-28T00:00:00.000Z'),
};

export const QUALIFICATION_EXTERNAL_PENDING: QualificationStatusView = {
  ...QUALIFICATION_NORMAL,
  recordId: 'qrec_external_pending',
  authority: 'EXTERNAL_SYSTEM',
  external: EXTERNAL_PENDING,
};

export const QUALIFICATION_EXTERNAL_ACKNOWLEDGED: QualificationStatusView = {
  ...QUALIFICATION_NORMAL,
  recordId: 'qrec_external_ack',
  authority: 'EXTERNAL_SYSTEM',
  external: EXTERNAL_ACKNOWLEDGED,
};

export const QUALIFICATION_REFERENCE_UNKNOWN: QualificationStatusView = {
  ...QUALIFICATION_NORMAL,
  recordId: 'qrec_reference_unknown',
  authority: 'EXTERNAL_SYSTEM',
  external: EXTERNAL_UNKNOWN_REFERENCE,
};

export const HOLD_CHANGE_REVIEW: OperationalHoldView = {
  holdId: 'hld_porosity',
  status: 'ACTIVE',
  reason: { messageKey: 'pos.fixture.hold.reason' },
  actionKinds: ['STEP_COMPLETION', 'QUALIFICATION_DECISION'],
  origin: { changeReviewId: 'chr_porosity' },
  releaseConditions: [
    { messageKey: 'pos.fixture.hold.releaseReviewed' },
    { messageKey: 'pos.fixture.hold.releaseApproved' },
  ],
  effectiveFrom: at('2026-12-15T16:20:00.000Z'),
};

export const NO_HOLDS: HoldsRegion = { items: [], state: 'EMPTY' };
export const ACTIVE_HOLDS: HoldsRegion = { items: [HOLD_CHANGE_REVIEW], state: 'READY' };
export const HOLDS_FAILED: HoldsRegion = { items: [], state: 'ERROR' };

/** RUN-HISTORICAL: a completed run whose outcome is history, not qualification. */
export const EXECUTION_HISTORICAL: ExecutionOutcomeView = {
  runId: 'run_historical',
  procedure: { name: 'Supplier first-article qualification' },
  version: { semver: '2.1.0' },
  state: 'COMPLETED',
  startedAt: at('2026-09-02T07:15:00.000Z'),
  completedAt: at('2026-09-04T15:40:00.000Z'),
  dataOrigin: 'RETROSPECTIVE',
  namespace: 'demo-retro',
};
