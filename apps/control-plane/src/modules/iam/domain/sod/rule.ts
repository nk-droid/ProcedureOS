import type { AuthzFacts, PermissionKey, SodResult, SodRuleKey } from '@procedureos/contracts';
import type { MappingMembership } from '../evaluator/sod.js';

export type SodRuleContext = {
  readonly permission: PermissionKey;
  /** The acting user, plus the delegator under a delegation (R2): a violation by either counts. */
  readonly subjects: readonly string[];
  readonly facts: AuthzFacts;
  readonly membership: MappingMembership | null;
  /** The tenant rule's `parameters`. */
  readonly parameters: Readonly<Record<string, unknown>>;
};

/**
 * One separation-of-duties rule (S03 design §5.4). Pure; `NOT_APPLICABLE` for permissions or
 * facts the rule does not govern.
 */
export type SodRule = {
  readonly key: SodRuleKey;
  /** The procedure's PDL policy forbids the behaviour, which enforces the rule (S03-DR-060). */
  readonly procedureForbids: (facts: AuthzFacts) => boolean;
  readonly evaluate: (context: SodRuleContext) => SodResult;
};

export const overlaps = (subjects: readonly string[], accounts: readonly string[]): boolean =>
  subjects.some((subject) => accounts.includes(subject));
