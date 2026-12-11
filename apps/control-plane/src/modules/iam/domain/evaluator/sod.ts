import type {
  AuthzFacts,
  PermissionKey,
  PolicySnapshotSodPolicy,
  SodMode,
  SodResult,
  SodRuleKey,
} from '@procedureos/contracts';

/** How the acting user belongs to the role mapping a permission is bound to (§5.3 step 4). */
export type MappingMembership = {
  readonly mappingKey: string;
  readonly via: 'DIRECT' | 'GROUP';
  readonly groupId?: string;
  readonly memberDecisionGrant: boolean;
};

export type SodInput = {
  readonly permission: PermissionKey;
  /** The acting user, plus the delegator under a delegation (R2). */
  readonly subjects: readonly string[];
  readonly facts: AuthzFacts;
  readonly policies: readonly PolicySnapshotSodPolicy[];
  readonly membership: MappingMembership | null;
};

export type SodOutcome = {
  readonly rule: SodRuleKey;
  readonly mode: SodMode;
  readonly result: SodResult;
};

/**
 * Step 6 of the evaluation (S03 design §5.4): every rule's result, in rule order; the first
 * `ENFORCE` violation decides. Runs only after a grant is established (S03-DR-042).
 */
export type SodEvaluator = (input: SodInput) => readonly SodOutcome[];
