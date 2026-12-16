import { sha256Canonical } from '@procedureos/contracts';
import type { ObligationReviewReason, Sha256 } from '@procedureos/contracts';
import type { DecisionApplication } from '../types/inputs.js';
import type { ExecObligation } from '../types/state.js';

/*
 * Whether a satisfaction still holds under a new decision (T10-007, design §5.5.3, S10-DR-043).
 * It does when reuse is allowed, the facts that supported the activation hash the same and the
 * qualification scope version is unchanged. Identical supporting facts after a transient
 * conflict therefore keep `SATISFIED` (E21).
 */

/** The supporting-facts hash of an obligation the decision does not activate by rule. */
export const NO_SUPPORTING_FACTS: Sha256 = sha256Canonical([]);

/** The hash the decision assigns to `key`'s supporting facts. */
export function supportingFactsHash(decision: DecisionApplication, o: ExecObligation): Sha256 {
  const activated = decision.activatedObligations.find((a) => a.key === o.key);
  return activated?.supportingFacts.valuesHash ?? o.activatingFacts.valuesHash;
}

/** `null` when the satisfaction carries over; otherwise why it needs review. */
export function incompatibility(
  o: ExecObligation,
  decision: DecisionApplication,
): ObligationReviewReason | null {
  const satisfied = o.satisfied;
  if (satisfied === null) return null;
  if (o.reusePolicy === 'NEVER') return 'REUSE_NEVER';
  if (satisfied.scopeVersionId !== decision.scopeVersionId) return 'SCOPE_CHANGED';
  if (satisfied.supportingFactsHash !== supportingFactsHash(decision, o)) {
    return 'SUPPORTING_FACTS_CHANGED';
  }
  return null;
}

export function compatible(o: ExecObligation, decision: DecisionApplication): boolean {
  return incompatibility(o, decision) === null;
}
