import type { SodRule } from '../rule.js';

/** S03-DR-058: when a second review is required, the change's classifier may not dispose it. */
export const changeDispositionSelfReview: SodRule = {
  key: 'CHANGE_DISPOSITION_SELF_REVIEW',
  procedureForbids: () => false,
  evaluate: ({ permission, subjects, facts }) => {
    if (permission !== 'change.dispose') return 'NOT_APPLICABLE';
    if (facts.kind !== 'CHANGE_IMPACT' && facts.kind !== 'CHANGE_REVIEW') return 'NOT_APPLICABLE';
    if (!facts.secondReviewRequired) return 'NOT_APPLICABLE';
    const classifier = facts.classifiedByAccountId;
    return classifier !== undefined && subjects.includes(classifier) ? 'VIOLATION' : 'PASS';
  },
};
