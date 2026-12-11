import { executionOf } from '../../evaluator/facts.js';
import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

/**
 * S03-DR-054: whoever performed covered work may not be the sole approver: denied when one
 * approval is required, or when this decision would complete the set and every existing approval
 * is a performer's too. An evidence submitter may not assess that evidence. Locked `ENFORCE`.
 */
export const performerSoleApprover: SodRule = {
  key: 'PERFORMER_SOLE_APPROVER',
  procedureForbids: (facts) =>
    executionOf(facts)?.policies.evidencePerformerSoleApproval === 'forbidden',
  evaluate: ({ permission, subjects, facts }) => {
    if (permission === 'evidence.assess') {
      if (facts.kind !== 'EVIDENCE') return 'NOT_APPLICABLE';
      return subjects.includes(facts.submittedByAccountId) ? 'VIOLATION' : 'PASS';
    }
    if (permission !== 'approval.decide' && permission !== 'qualification.decide') {
      return 'NOT_APPLICABLE';
    }
    if (facts.kind !== 'APPROVAL') return 'NOT_APPLICABLE';
    const performers = facts.coveredPerformerAccountIds;
    if (!overlaps(subjects, performers)) return 'PASS';
    if (facts.requiredApprovals <= 1) return 'VIOLATION';
    const approvals = facts.existingApprovals.filter((a) => a.outcome === 'APPROVE');
    const completesSet = facts.requiredApprovals - approvals.length <= 1;
    return completesSet && approvals.every((a) => performers.includes(a.accountId))
      ? 'VIOLATION'
      : 'PASS';
  },
};
