import { formatInstant } from '@procedureos/contracts';
import type {
  AssessmentView,
  EvidenceContent,
  EvidenceCurrentItem,
  EvidenceVersionView,
  EvidenceVerificationMethod,
} from '@procedureos/contracts';
import { methodLabelKey } from '../domain/labels.js';
import type { AssessmentRow, RecordRow } from '../repo/evidence.repo.js';
import { assessorOf } from '../repo/evidence.repo.js';

type Checks = EvidenceCurrentItem['checks'];

const checksOf = (a: AssessmentRow): Checks => ({
  schema: a.schema_result as Checks['schema'],
  applicability: a.applicability_result as Checks['applicability'],
  freshness: a.freshness_result as Checks['freshness'],
  integrity: a.integrity_result as Checks['integrity'],
});

/** Check results, method and acceptance stay separate fields (EVD-003); no payload value is read. */
export function toVersionView(record: RecordRow, a: AssessmentRow): EvidenceVersionView {
  const by = record.submitted_by as { accountId?: unknown } | null;
  const submitter = typeof by?.accountId === 'string' ? by.accountId : null;
  return {
    evidenceId: record.id as EvidenceVersionView['evidenceId'],
    lineageId: record.lineage_id as EvidenceVersionView['lineageId'],
    versionNo: record.version_no,
    recordKind: record.record_kind as EvidenceVersionView['recordKind'],
    obligationId: record.obligation_id as EvidenceVersionView['obligationId'],
    obligationKey: record.obligation_key,
    type: record.evidence_type as EvidenceVersionView['type'],
    contractRef: record.contract_ref,
    submittedAt: formatInstant(record.submitted_at),
    ...(submitter === null ? {} : { submittedByAccountId: submitter }),
    latestAssessmentId: a.id as AssessmentView['assessmentId'],
    checks: checksOf(a),
    method: a.verification_method as EvidenceVerificationMethod,
    acceptance: a.acceptance as EvidenceVersionView['acceptance'],
  };
}

/** The submitted values and the last person's review, as stored; `getEvidence` only. */
export function toContent(
  record: RecordRow,
  assessments: readonly AssessmentRow[],
): EvidenceContent {
  const statement = (record.attestation as { statement?: unknown } | null)?.statement;
  const reviewed = assessments.findLast(
    (a) => a.evidence_id === record.id && a.assessment_kind === 'REVIEWER',
  );
  const reviewer = reviewed === undefined ? null : assessorOf(reviewed.verifier);
  return {
    evidenceId: record.id as EvidenceContent['evidenceId'],
    ...(record.payload === null
      ? {}
      : { fields: record.payload as NonNullable<EvidenceContent['fields']> }),
    ...(typeof statement === 'string' ? { statement } : {}),
    ...(reviewed === undefined
      ? {}
      : {
          review: {
            acceptance: reviewed.acceptance as EvidenceCurrentItem['acceptance'],
            ...(reviewed.statement === null ? {} : { statement: reviewed.statement }),
            ...(reviewed.reason_text === null ? {} : { reason: reviewed.reason_text }),
            ...(reviewer === null ? {} : { reviewerAccountId: reviewer }),
            assessedAt: formatInstant(reviewed.assessed_at),
          },
        }),
  };
}

export function toCurrentItem(record: RecordRow, a: AssessmentRow): EvidenceCurrentItem {
  const method = a.verification_method as EvidenceVerificationMethod;
  return {
    evidenceId: record.id as EvidenceCurrentItem['evidenceId'],
    lineageId: record.lineage_id as EvidenceCurrentItem['lineageId'],
    versionNo: record.version_no,
    type: record.evidence_type as EvidenceCurrentItem['type'],
    checks: checksOf(a),
    method,
    methodLabelKey: methodLabelKey(method),
    acceptance: a.acceptance as EvidenceCurrentItem['acceptance'],
    ...(a.freshness_valid_until === null
      ? {}
      : { freshnessValidUntil: formatInstant(a.freshness_valid_until) }),
  };
}

export function toAssessmentView(a: AssessmentRow): AssessmentView {
  const verifier = assessorOf(a.verifier);
  return {
    assessmentId: a.id as AssessmentView['assessmentId'],
    evidenceId: a.evidence_id as AssessmentView['evidenceId'],
    kind: a.assessment_kind as AssessmentView['kind'],
    checks: checksOf(a),
    method: a.verification_method as EvidenceVerificationMethod,
    acceptance: a.acceptance as AssessmentView['acceptance'],
    reasonCodes: a.reason_codes,
    assessedAt: formatInstant(a.assessed_at),
    ...(verifier === null ? {} : { verifierAccountId: verifier }),
  };
}
