import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

/** Approving reviews by non-authors a publish by an author needs (`minIndependentApprovals`). */
function independentApprovalsNeeded(parameters: Readonly<Record<string, unknown>>): number {
  const value = parameters['minIndependentApprovals'];
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : 1;
}

/**
 * S03-DR-055: a draft author may not review it, nor publish it without enough approving reviews
 * by non-authors. Enforced by default, and by `requireIndependentReview` in the procedure policy.
 */
export const authorSelfPublish: SodRule = {
  key: 'AUTHOR_SELF_PUBLISH',
  procedureForbids: (facts) =>
    facts.kind === 'PROCEDURE_VERSION' && facts.policies.requireIndependentReview === true,
  evaluate: ({ permission, subjects, facts, parameters }) => {
    if (permission !== 'procedure.review' && permission !== 'procedure.publish') {
      return 'NOT_APPLICABLE';
    }
    if (facts.kind !== 'PROCEDURE_VERSION') return 'NOT_APPLICABLE';
    const authors = facts.draftAuthorAccountIds;
    if (!overlaps(subjects, authors)) return 'PASS';
    if (permission === 'procedure.review') return 'VIOLATION';
    const independent = facts.reviews.filter(
      (r) => r.outcome === 'APPROVE' && !authors.includes(r.reviewerAccountId),
    ).length;
    return independent < independentApprovalsNeeded(parameters) ? 'VIOLATION' : 'PASS';
  },
};
