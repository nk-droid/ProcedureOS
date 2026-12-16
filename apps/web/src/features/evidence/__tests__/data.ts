import { NOW, uid } from '../../__tests__/harness.js';
import { RUN_ID, requiredEvidence, runView } from '../../executions/__tests__/data.js';

export { RUN_ID, runView };
export const OBLIGATION_ID = uid('obl', '01JBL1');
export const EVIDENCE_ID = uid('evd', '01JEVD1');

const CHECKS = { schema: 'PASS', applicability: 'PASS', freshness: 'PASS', integrity: 'PASS' };

function withItem(patch: Record<string, unknown>) {
  const base = requiredEvidence(false);
  const [item] = base.required;
  return { ...base, required: [{ ...item, ...patch }] };
}

export const missing = (permitted = true) =>
  withItem({ nextAction: { kind: 'SUBMIT', roleKey: 'qualityEngineer', permitted } });

export const pendingReview = (permitted = true) =>
  withItem({
    current: [
      {
        evidenceId: EVIDENCE_ID,
        lineageId: EVIDENCE_ID,
        versionNo: 1,
        type: 'STRUCTURED_VALUE',
        checks: CHECKS,
        method: 'SUBMITTED_UNVERIFIED',
        methodLabelKey: 'pos.evidence.method.submittedUnverified',
        acceptance: 'PENDING',
        freshnessValidUntil: NOW,
      },
    ],
    gate: {
      satisfied: false,
      blockReason: 'EVIDENCE_NOT_ACCEPTED',
      reasonCodes: ['ACCEPTANCE_PENDING'],
    },
    nextAction: { kind: 'ASSESS', roleKey: 'qualityManager', permitted },
  });

export const satisfied = () =>
  withItem({
    current: [
      {
        evidenceId: EVIDENCE_ID,
        lineageId: EVIDENCE_ID,
        versionNo: 1,
        type: 'STRUCTURED_VALUE',
        checks: CHECKS,
        method: 'HUMAN_ATTESTED',
        methodLabelKey: 'pos.evidence.method.humanAttested',
        acceptance: 'ACCEPTED',
      },
    ],
    gate: { satisfied: true, reasonCodes: [] },
    nextAction: { kind: 'NONE', permitted: false },
  });

export const submissionResult = {
  evidenceId: EVIDENCE_ID,
  lineageId: EVIDENCE_ID,
  versionNo: 1,
  intakeAssessmentId: uid('eva', '01JEVA1'),
  checks: { ...CHECKS, integrity: 'NOT_EVALUATED' },
  verificationMethod: 'SUBMITTED_UNVERIFIED',
  acceptance: 'PENDING',
  reasonCodes: ['ACCEPTANCE_PENDING'],
  gate: { satisfied: false, reasonCodes: ['ACCEPTANCE_PENDING'] },
};

export const assessmentResult = {
  assessmentId: uid('eva', '01JEVA2'),
  acceptance: 'ACCEPTED',
  checks: CHECKS,
  method: 'HUMAN_ATTESTED',
  gate: { satisfied: true, reasonCodes: [] },
};
