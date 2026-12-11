import type { PermissionKey } from '@procedureos/contracts';
import { executionOf } from '../../evaluator/facts.js';
import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

const GOVERNED: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  'approval.decide',
  'qualification.decide',
  'waiver.decide',
  'scope.resolve.override',
]);

/**
 * S03-DR-053: the execution's requester, and its initiator unless `includeInitiator` is `false`,
 * may not decide on it. Locked `ENFORCE` in R1.
 */
export const requesterSelfApproval: SodRule = {
  key: 'REQUESTER_SELF_APPROVAL',
  procedureForbids: (facts) => executionOf(facts)?.policies.requesterSelfApproval === 'forbidden',
  evaluate: ({ permission, subjects, facts, parameters }) => {
    if (!GOVERNED.has(permission)) return 'NOT_APPLICABLE';
    const execution = executionOf(facts);
    if (execution === undefined) return 'NOT_APPLICABLE';
    const requesters = [execution.requesterAccountId];
    if (parameters['includeInitiator'] !== false) requesters.push(execution.initiatorAccountId);
    return overlaps(subjects, requesters) ? 'VIOLATION' : 'PASS';
  },
};
