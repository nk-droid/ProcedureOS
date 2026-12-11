import type { SodRuleKey } from '@procedureos/contracts';
import type { SodRule } from '../rule.js';

/**
 * A rule whose facts no module loads yet: `DESTRUCTIVE_ACTION_SELF_CONFIRM` needs the S22 request
 * (R2). Until then it applies to nothing; its mode is still recorded.
 */
export function pendingFactsRule(key: SodRuleKey): SodRule {
  return { key, procedureForbids: () => false, evaluate: () => 'NOT_APPLICABLE' };
}
