import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

/** S03-DR-058: neither the waiver's requester nor the deviation's raiser may decide it. */
export const waiverSelfDecision: SodRule = {
  key: 'WAIVER_SELF_DECISION',
  procedureForbids: () => false,
  evaluate: ({ permission, subjects, facts }) => {
    if (permission !== 'waiver.decide' || facts.kind !== 'WAIVER') return 'NOT_APPLICABLE';
    return overlaps(subjects, [facts.requestedByAccountId, facts.deviationRaisedByAccountId])
      ? 'VIOLATION'
      : 'PASS';
  },
};
