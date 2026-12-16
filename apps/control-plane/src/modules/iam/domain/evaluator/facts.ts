import { canonicalize, sha256Of } from '@procedureos/contracts';
import type {
  AuthzFacts,
  ExecutionFacts,
  GrantConstraint,
  Instant,
  PermissionKey,
  ResourceKind,
  ResourceRef,
  Sha256,
} from '@procedureos/contracts';
import type { MemberScope } from './compiled-policy.js';

/**
 * What the evaluator reads from `AuthzFacts` (S03 design §4.1, §4.4). Every helper answers "no"
 * when the facts do not say: a constraint or scope the facts cannot establish is not met.
 */

/** Resource kinds with their own facts shape; the rest are described by `GENERIC` facts. */
const DEDICATED_FACTS: ReadonlySet<ResourceKind> = new Set<ResourceKind>([
  'TENANT',
  'PROCEDURE',
  'PROCEDURE_DRAFT',
  'PROCEDURE_VERSION',
  'SOURCE',
  'EXECUTION',
  'STEP',
  'APPROVAL',
  'EVIDENCE',
  'DEVIATION',
  'WAIVER',
  'QUALIFICATION_SCOPE',
  'QUALIFICATION_RECORD',
  'CHANGE_REVIEW',
  'CHANGE_IMPACT',
  'HOLD',
  'MIGRATION_PLAN',
  'ROLE',
  'ROLE_MAPPING',
]);

/** Facts describe the resource: same kind, or `GENERIC` for a kind without its own shape. */
export function factsDescribe(resource: ResourceRef, facts: AuthzFacts): boolean {
  if (facts.kind === 'GENERIC') return !DEDICATED_FACTS.has(resource.kind);
  return facts.kind === resource.kind;
}

/** The execution a resource belongs to, when its facts carry one. */
export function executionOf(facts: AuthzFacts): ExecutionFacts | undefined {
  switch (facts.kind) {
    case 'EXECUTION':
    case 'STEP':
    case 'APPROVAL':
    case 'MIGRATION_PLAN':
    case 'EVIDENCE':
    case 'DEVIATION':
    case 'WAIVER':
    case 'QUALIFICATION_SCOPE':
    case 'QUALIFICATION_RECORD':
      return facts.execution;
    case 'TENANT':
    case 'PROCEDURE':
    case 'PROCEDURE_DRAFT':
    case 'PROCEDURE_VERSION':
    case 'SOURCE':
    case 'CHANGE_REVIEW':
    case 'CHANGE_IMPACT':
    case 'HOLD':
    case 'ROLE':
    case 'ROLE_MAPPING':
    case 'GENERIC':
      return undefined;
  }
}

/** Procedures the resource belongs to, for `PROCEDURE`-scoped grants (S03-DR-033). */
export function procedureIdsOf(facts: AuthzFacts): readonly string[] {
  switch (facts.kind) {
    case 'PROCEDURE':
    case 'PROCEDURE_DRAFT':
    case 'PROCEDURE_VERSION':
      return [facts.procedureId];
    case 'SOURCE':
    case 'CHANGE_REVIEW':
    case 'CHANGE_IMPACT':
    case 'HOLD':
      return facts.procedureIds;
    case 'QUALIFICATION_SCOPE':
    case 'QUALIFICATION_RECORD': {
      const procedureId = facts.procedureId ?? facts.execution?.procedureId;
      return procedureId === undefined ? [] : [procedureId];
    }
    case 'GENERIC':
      return facts.procedureIds ?? [];
    case 'TENANT':
    case 'ROLE':
    case 'ROLE_MAPPING':
      return [];
    case 'EXECUTION':
    case 'STEP':
    case 'APPROVAL':
    case 'MIGRATION_PLAN':
    case 'EVIDENCE':
    case 'DEVIATION':
    case 'WAIVER': {
      const execution = executionOf(facts);
      return execution === undefined ? [] : [execution.procedureId];
    }
  }
}

/** `OWNED`: procedure owners, or the execution's owners and its procedure's owners (§4.4). */
function ownersOf(facts: AuthzFacts): readonly string[] {
  switch (facts.kind) {
    case 'PROCEDURE':
    case 'PROCEDURE_DRAFT':
    case 'PROCEDURE_VERSION':
    case 'CHANGE_REVIEW':
    case 'CHANGE_IMPACT':
      return facts.ownerAccountIds;
    case 'GENERIC':
      return facts.ownerAccountIds ?? [];
    case 'TENANT':
    case 'SOURCE':
    case 'HOLD':
    case 'ROLE':
    case 'ROLE_MAPPING':
      return [];
    case 'EXECUTION':
    case 'STEP':
    case 'APPROVAL':
    case 'MIGRATION_PLAN':
    case 'EVIDENCE':
    case 'DEVIATION':
    case 'WAIVER':
    case 'QUALIFICATION_SCOPE':
    case 'QUALIFICATION_RECORD': {
      const execution = executionOf(facts);
      return execution === undefined
        ? []
        : [...execution.ownerAccountIds, ...execution.procedureOwnerAccountIds];
    }
  }
}

/** `PARTICIPATING`: the execution's participants, plus a step's assignees and performers. */
function participantsOf(facts: AuthzFacts): readonly string[] {
  if (facts.kind === 'GENERIC') return facts.participantAccountIds ?? [];
  const participants = executionOf(facts)?.participantAccountIds ?? [];
  return facts.kind === 'STEP'
    ? [...participants, ...facts.assigneeAccountIds, ...facts.performerAccountIds]
    : participants;
}

/** `ASSIGNED`: the step's assignees. */
function assigneesOf(facts: AuthzFacts): readonly string[] {
  return facts.kind === 'STEP' ? facts.assigneeAccountIds : [];
}

/** `SELF`: whoever created the record. */
function creatorOf(facts: AuthzFacts): string | undefined {
  if (facts.kind === 'EVIDENCE') return facts.submittedByAccountId;
  if (facts.kind === 'DEVIATION') return facts.raisedByAccountId;
  if (facts.kind === 'WAIVER') return facts.requestedByAccountId;
  if (facts.kind === 'GENERIC') return facts.createdByAccountId;
  return undefined;
}

export function constraintSatisfied(
  constraint: GrantConstraint,
  accountId: string,
  facts: AuthzFacts,
): boolean {
  switch (constraint) {
    case 'ANY':
      return true;
    case 'OWNED':
      return ownersOf(facts).includes(accountId);
    case 'PARTICIPATING':
      return participantsOf(facts).includes(accountId);
    case 'ASSIGNED':
      return assigneesOf(facts).includes(accountId);
    case 'SELF':
      return creatorOf(facts) === accountId;
  }
}

/** `ORG_UNIT` scopes arrive with R3; until then they match nothing. */
export function scopeMatches(scope: MemberScope, facts: AuthzFacts): boolean {
  switch (scope.kind) {
    case 'TENANT':
      return true;
    case 'PROCEDURE':
      return procedureIdsOf(facts).includes(scope.id);
    case 'ORG_UNIT':
      return false;
  }
}

/** Whether a scope can admit any resource: `ORG_UNIT` scopes match nothing until R3. */
export function scopeAdmitsAny(scope: MemberScope): boolean {
  switch (scope.kind) {
    case 'TENANT':
    case 'PROCEDURE':
      return true;
    case 'ORG_UNIT':
      return false;
  }
}

/** Within `[validFrom, validUntil)` (S03-DR-033). */
export function activeAt(
  interval: { readonly validFrom: Instant; readonly validUntil: Instant | null },
  now: Instant,
): boolean {
  const at = Date.parse(now);
  return (
    Date.parse(interval.validFrom) <= at &&
    (interval.validUntil === null || at < Date.parse(interval.validUntil))
  );
}

/** Permissions bound to a role mapping named by the resource (§4.4 "resource rule"). */
const BINDINGS: Partial<Record<PermissionKey, (facts: AuthzFacts) => string | undefined>> = {
  'approval.decide': (f) => (f.kind === 'APPROVAL' ? f.approvalRoleBinding : undefined),
  'evidence.assess': (f) => (f.kind === 'EVIDENCE' ? f.reviewerRoleBinding : undefined),
  'waiver.decide': (f) => (f.kind === 'WAIVER' ? f.deciderRoleBinding : undefined),
  'qualification.decide': (f) =>
    f.kind === 'QUALIFICATION_SCOPE' || f.kind === 'QUALIFICATION_RECORD'
      ? f.decisionRoleBinding
      : undefined,
  'hold.release': (f) => (f.kind === 'HOLD' ? f.releaseRoleBinding : undefined),
};

/**
 * The role binding a permission must also satisfy on this resource: `undefined` when the
 * permission has none here. Approval facts always carry one.
 */
export function bindingOf(permission: PermissionKey, facts: AuthzFacts): string | undefined {
  return BINDINGS[permission]?.(facts);
}

const ROLE_MAPPING_BINDING = /^role-mapping:([a-z][a-z0-9-]{1,63})$/;

/** `role-mapping:<key>` → `<key>`; any other binding resolves to no mapping (fail closed). */
export function mappingKeyOf(binding: string): string | null {
  return ROLE_MAPPING_BINDING.exec(binding)?.[1] ?? null;
}

/** `sha256` of the canonical facts without `loadedAt`/`loadedBy` (S03 design §5.3). */
export function factsDigest(facts: AuthzFacts): Sha256 {
  const content = Object.fromEntries(
    Object.entries(facts).filter(([key]) => key !== 'loadedAt' && key !== 'loadedBy'),
  );
  return sha256Of(canonicalize(content));
}
