import { executionOf } from '../../evaluator/facts.js';
import { overlaps } from '../rule.js';
import type { SodRule } from '../rule.js';

/**
 * S03-DR-057: who decided one node of a declared independent set may not decide another node of
 * that set in the same execution. Nodes the facts do not report count as undecided.
 */
export const distinctApprovers: SodRule = {
  key: 'DISTINCT_APPROVERS',
  procedureForbids: (facts) => (executionOf(facts)?.policies.distinctApproverSets ?? []).length > 0,
  evaluate: ({ permission, subjects, facts }) => {
    if (permission !== 'approval.decide' || facts.kind !== 'APPROVAL') return 'NOT_APPLICABLE';
    const sets = (facts.execution.policies.distinctApproverSets ?? []).filter((set) =>
      set.includes(facts.nodeId),
    );
    if (sets.length === 0) return 'NOT_APPLICABLE';
    const violates = sets.some((set) =>
      set
        .filter((node) => node !== facts.nodeId)
        .some((node) => overlaps(subjects, facts.approversOfRelatedNodes[node] ?? [])),
    );
    return violates ? 'VIOLATION' : 'PASS';
  },
};
