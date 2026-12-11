import type { SodRule } from '../rule.js';

/** S03-DR-058: when a second review is required, the plan's author may not approve it. */
export const migrationSelfApproval: SodRule = {
  key: 'MIGRATION_SELF_APPROVAL',
  procedureForbids: (facts) =>
    facts.kind === 'MIGRATION_PLAN' &&
    (facts.execution.policies.secondReviewFor ?? []).includes('MIGRATION'),
  evaluate: ({ permission, subjects, facts }) => {
    if (permission !== 'migration.approve' || facts.kind !== 'MIGRATION_PLAN') {
      return 'NOT_APPLICABLE';
    }
    if (!facts.secondReviewRequired) return 'NOT_APPLICABLE';
    return subjects.includes(facts.plannedByAccountId) ? 'VIOLATION' : 'PASS';
  },
};
