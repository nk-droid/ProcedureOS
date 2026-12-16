import { DecisionBasisV1, sha256Canonical } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';

/*
 * The NFR-AUD-007 decision basis of a qualification record (design §3.10, S13-DR-041): IDs,
 * hashes, codes and times only. It is stored on the record and attached to the decision's audit
 * row; its canonical hash pins the record to exactly what it rested on.
 */

export type DecisionBasisFacts = Omit<DecisionBasisV1, 'schema'>;

/** The validated basis and its canonical hash; a basis that does not validate throws. */
export function decisionBasis(facts: DecisionBasisFacts): {
  readonly basis: DecisionBasisV1;
  readonly hash: Sha256;
} {
  const basis = DecisionBasisV1.parse({ schema: 'qualification-decision-basis@1', ...facts });
  return { basis, hash: sha256Canonical(basis) };
}

/** Findings the decision's context named, in key order; all applicable to the scope. */
export function findingsBasis(findingKeys: readonly string[]): DecisionBasisFacts['findings'] {
  return [...new Set(findingKeys)]
    .sort()
    .map((findingKey) => ({ findingKey, applicability: 'APPLICABLE' as const }));
}
