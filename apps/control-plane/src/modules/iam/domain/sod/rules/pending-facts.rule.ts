import type { SodRuleKey } from '@procedureos/contracts';
import type { SodRule } from '../rule.js';

/**
 * A rule whose facts no module loads yet: `ADMIN_SELF_GRANT_CONTROLLED` needs the role-assignment
 * target (T03-013/T03-048), `DESTRUCTIVE_ACTION_SELF_CONFIRM` the S22 request (R2). Until then it
 * applies to nothing; its mode is still recorded.
 */
export function pendingFactsRule(key: SodRuleKey): SodRule {
  return { key, procedureForbids: () => false, evaluate: () => 'NOT_APPLICABLE' };
}
