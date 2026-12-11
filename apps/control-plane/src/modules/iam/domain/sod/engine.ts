import { SOD_RULE_KEYS } from '@procedureos/contracts';
import type {
  AuthzFacts,
  PolicySnapshotSodPolicy,
  SodMode,
  SodRuleKey,
} from '@procedureos/contracts';
import { procedureIdsOf } from '../evaluator/facts.js';
import type { SodEvaluator } from '../evaluator/sod.js';
import { DEFAULT_SOD_POLICIES } from '../seed-defaults.js';
import type { SodRule } from './rule.js';

type TenantRule = Pick<PolicySnapshotSodPolicy, 'mode' | 'locked' | 'parameters'>;

/** A rule the tenant lacks a row for is enforced and locked: fail closed. */
const MISSING: TenantRule = { mode: 'ENFORCE', locked: true, parameters: {} };

function tenantRule(key: SodRuleKey, policies: readonly PolicySnapshotSodPolicy[]): TenantRule {
  return (
    policies.find((p) => p.ruleKey === key && p.scope.kind === 'TENANT') ??
    DEFAULT_SOD_POLICIES.find((p) => p.ruleKey === key) ??
    MISSING
  );
}

/**
 * The effective mode of a rule on a resource (S03-DR-060): the tenant rule, enforced by a
 * procedure-scoped row or by the procedure's PDL policy; a procedure-scoped `DISABLED` row relaxes
 * only an unlocked tenant rule.
 */
export function effectiveSod(
  rule: SodRule,
  policies: readonly PolicySnapshotSodPolicy[],
  facts: AuthzFacts,
): { readonly mode: SodMode; readonly parameters: Readonly<Record<string, unknown>> } {
  const tenant = tenantRule(rule.key, policies);
  const procedureIds = procedureIdsOf(facts);
  const scoped = policies.filter(
    (p) =>
      p.ruleKey === rule.key && p.scope.kind === 'PROCEDURE' && procedureIds.includes(p.scope.id),
  );
  let mode = tenant.mode;
  if (scoped.some((p) => p.mode === 'ENFORCE')) mode = 'ENFORCE';
  else if (scoped.length > 0 && !tenant.locked) mode = 'DISABLED';
  if (rule.procedureForbids(facts)) mode = 'ENFORCE';
  return { mode, parameters: tenant.parameters };
}

/**
 * The SoD engine (S03 design §5.4): every rule, in {@link SOD_RULE_KEYS} order, with its effective
 * mode and result, so the trace records them all; the evaluator denies on the first enforced
 * violation. Every key needs a rule.
 */
export function createSodEngine(rules: Readonly<Record<SodRuleKey, SodRule>>): SodEvaluator {
  return ({ permission, subjects, facts, policies, membership }) =>
    SOD_RULE_KEYS.map((key) => {
      const rule = rules[key];
      const { mode, parameters } = effectiveSod(rule, policies, facts);
      return {
        rule: key,
        mode,
        result: rule.evaluate({ permission, subjects, facts, membership, parameters }),
      };
    });
}
