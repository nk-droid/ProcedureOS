import type {
  DecisionRuleResult,
  Instant,
  RuleResult,
  RuntimeTypedValue,
  TypedDecisionInput,
} from '@procedureos/contracts';
import type { RuntimeEvaluator } from '../types/env.js';
import type { RuntimeRule, RuntimeRuleOutcome, RuntimeRuleSet } from '../types/ir-view.js';

/*
 * Three-valued rule evaluation (T10-006, design §5.5.2, S10-DR-020, CDR-006). Rules run in declared
 * order through the S06 evaluator (IF-20): `TRUE` selects the rule, `FALSE` continues, and
 * `UNKNOWN` (an unknown input, an evaluator error or a limit) continues unless the rule declares
 * an `onUnknown` outcome, which is then selected (S06 design §4.3). No match selects `otherwise`.
 * An UNKNOWN never reads as `false`.
 */

export type RuleEvaluation = {
  readonly outcome: RuntimeRuleOutcome;
  /** The rule whose outcome was selected; `null` for `otherwise`. */
  readonly selectedRule: RuntimeRule | null;
  /** Rules that evaluated `TRUE` and were selected (at most one). */
  readonly matchedRuleIds: readonly string[];
  readonly ruleResults: readonly DecisionRuleResult[];
  readonly reasonCodes: readonly string[];
};

export const DECISION_REASON_CODES = {
  RULE_MATCHED: 'RULE_MATCHED',
  RULE_INPUT_UNKNOWN: 'RULE_INPUT_UNKNOWN',
  RULE_EVALUATION_FAILED: 'RULE_EVALUATION_FAILED',
  UNKNOWN_OUTCOME_SELECTED: 'UNKNOWN_OUTCOME_SELECTED',
  NO_RULE_MATCHED: 'NO_RULE_MATCHED',
} as const;

function triOf(
  rule: RuntimeRule,
  bindings: ReadonlyMap<string, RuntimeTypedValue>,
  evaluator: RuntimeEvaluator,
  evaluationTime: Instant,
): { readonly result: RuleResult; readonly failed: boolean } {
  const res = evaluator.evaluate(rule.when, bindings, { evaluationTime });
  if (!res.ok) return { result: 'UNKNOWN', failed: true };
  // A non-logical value or a null truth is UNKNOWN: fail closed (INV-05).
  return { result: res.tri ?? 'UNKNOWN', failed: res.errors.length > 0 };
}

/** Evaluates `rules` over `bindings`; `inputs` supply each rule's unknown inputs for the record. */
export function evaluateRules(
  rules: RuntimeRuleSet,
  inputs: readonly TypedDecisionInput[],
  bindings: ReadonlyMap<string, RuntimeTypedValue>,
  evaluator: RuntimeEvaluator,
  evaluationTime: Instant,
): RuleEvaluation {
  const states = new Map(inputs.map((input) => [input.name, input.state]));
  const results: DecisionRuleResult[] = [];
  const reasons = new Set<string>();
  let selected: { rule: RuntimeRule; outcome: RuntimeRuleOutcome; matched: boolean } | null = null;
  for (const rule of rules.rules) {
    if (selected !== null) {
      results.push({ ruleId: rule.id, result: 'NOT_EVALUATED', unknownInputs: [] });
      continue;
    }
    const { result, failed } = triOf(rule, bindings, evaluator, evaluationTime);
    const unknownInputs = rule.inputs
      .map((input) => input.path)
      .filter((path) => states.get(path) !== 'known');
    results.push({ ruleId: rule.id, result, unknownInputs: [...new Set(unknownInputs)].sort() });
    if (failed) reasons.add(DECISION_REASON_CODES.RULE_EVALUATION_FAILED);
    if (result === 'TRUE') {
      selected = { rule, outcome: rule.onTrue, matched: true };
      reasons.add(DECISION_REASON_CODES.RULE_MATCHED);
    } else if (result === 'UNKNOWN') {
      reasons.add(DECISION_REASON_CODES.RULE_INPUT_UNKNOWN);
      if (rule.onUnknown !== null) {
        selected = { rule, outcome: rule.onUnknown, matched: false };
        reasons.add(DECISION_REASON_CODES.UNKNOWN_OUTCOME_SELECTED);
      }
    }
  }
  if (selected === null) reasons.add(DECISION_REASON_CODES.NO_RULE_MATCHED);
  return {
    outcome: selected?.outcome ?? rules.otherwise,
    selectedRule: selected?.rule ?? null,
    matchedRuleIds: selected?.matched === true ? [selected.rule.id] : [],
    ruleResults: results,
    reasonCodes: [...reasons],
  };
}
