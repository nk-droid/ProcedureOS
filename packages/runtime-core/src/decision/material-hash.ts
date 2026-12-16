import { sha256Canonical } from '@procedureos/contracts';
import type { Sha256, TypedDecisionInput } from '@procedureos/contracts';
import type { RuntimeRuleSet } from '../types/ir-view.js';

/*
 * Decision hashes (T10-006, S10-DR-024/025) over RFC 8785 canonical JSON (IF-03). The material
 * inputs are the ones a rule reads (S10-DR-025); obligation applicability is by rule, so there are
 * no others. The material projection of an input is what the rules can observe: its name, state,
 * value and exclusion reason. `checkedAt`, source references and the fields no rule reads (such as
 * the snapshot's own ID) are not material, so a refresh that re-reads the same facts hashes the
 * same and is `REAFFIRMED`.
 */

const material = (input: TypedDecisionInput) => ({
  name: input.name,
  state: input.state,
  value: input.value,
  exclusionReason: input.exclusionReason ?? null,
});

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** The names of the inputs some rule reads: the material ones (S10-DR-025). */
export function materialInputNames(rules: Pick<RuntimeRuleSet, 'rules'>): ReadonlySet<string> {
  return new Set(rules.rules.flatMap((rule) => rule.inputs.map((input) => input.path)));
}

/** `material_inputs_hash`: order-independent over the material projection of `inputs`. */
export function materialInputsHash(inputs: readonly TypedDecisionInput[]): Sha256 {
  return sha256Canonical([...inputs].map(material).sort(byName));
}

/** The `valuesHash` of the supporting facts named `names` (S10-DR-028). */
export function supportingValuesHash(
  inputs: readonly TypedDecisionInput[],
  names: readonly string[],
): Sha256 {
  const wanted = new Set(names);
  return sha256Canonical(
    inputs
      .filter((input) => wanted.has(input.name))
      .map(material)
      .sort(byName),
  );
}

/** What `evaluation_hash` covers: same artifact, rules, inputs and time ⇒ same hash (S10-AC-017). */
export type EvaluationHashInput = {
  readonly artifactHash: Sha256;
  readonly rulesHash: Sha256;
  readonly materialInputsHash: Sha256;
  readonly evaluationTime: string;
  readonly route: string;
  readonly matchedRuleIds: readonly string[];
  readonly ruleResults: readonly { readonly ruleId: string; readonly result: string }[];
  readonly permittedDispositions: readonly string[];
  readonly activatedObligationKeys: readonly string[];
  readonly runtimeCoreVersion: string;
};

export function evaluationHash(input: EvaluationHashInput): Sha256 {
  return sha256Canonical({
    ...input,
    ruleResults: input.ruleResults.map((r) => ({ ruleId: r.ruleId, result: r.result })),
    activatedObligationKeys: [...input.activatedObligationKeys].sort(),
  });
}
