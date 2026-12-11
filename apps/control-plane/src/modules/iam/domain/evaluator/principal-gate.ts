import { CONTINUATIONS, PRINCIPAL_POLICY } from '@procedureos/contracts';
import type {
  AtlassianOperationClass,
  AuditEventView,
  AuthzReason,
  ContinuationRef,
  Instant,
  PermissionKey,
  Principal,
  PrincipalPolicyRule,
  PrincipalType,
  TenantId,
} from '@procedureos/contracts';

/**
 * Domain permissions that fall under an operation class of `PRINCIPAL_POLICY` without being
 * controlled. Controlled permissions and commands are `CONTROLLED_COMMAND`s.
 */
const OPERATION_CLASS_BY_PERMISSION: Readonly<
  Partial<Record<PermissionKey, AtlassianOperationClass>>
> = Object.freeze({ 'source.import': 'IMPORT_SOURCE' });

/**
 * How principal types exercise a permission no operation class covers (S03 design §5.3): users and
 * agents through their grants, apps by command registration for their reason (S03-DR-044), jobs
 * only as continuations.
 */
const UNCLASSIFIED_RULES: Readonly<Record<PrincipalType, PrincipalPolicyRule>> = Object.freeze({
  USER: 'IF_AUTHORIZED',
  AGENT_ON_BEHALF_OF_USER: 'IF_AUTHORIZED',
  APP: 'AS_APP',
  SYSTEM_JOB: 'CONTINUATIONS_ONLY',
});

/** The `PRINCIPAL_POLICY` row governing a permission; `null` for a permission without a class. */
export function operationClassOf(
  permission: PermissionKey,
  controlled: boolean,
): AtlassianOperationClass | null {
  if (controlled) return 'CONTROLLED_COMMAND';
  return OPERATION_CLASS_BY_PERMISSION[permission] ?? null;
}

/**
 * The principal-policy rule for one principal type exercising a permission (S03 design §6.2).
 * `authorize` and the startup conformance check both read it, so a registration the check accepts
 * is one the evaluator can allow.
 */
export function permissionRule(
  principalType: PrincipalType,
  permission: PermissionKey,
  controlled: boolean,
): PrincipalPolicyRule {
  const operationClass = operationClassOf(permission, controlled);
  return operationClass === null
    ? UNCLASSIFIED_RULES[principalType]
    : PRINCIPAL_POLICY[operationClass][principalType];
}

/** How long after the user's decision a job may still continue it (S03-DR-044). */
export const CONTINUATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The fields of the originating command's audit event the continuation check reads. */
export type ContinuationOrigin = Pick<
  AuditEventView,
  | 'id'
  | 'tenantId'
  | 'kind'
  | 'result'
  | 'controlled'
  | 'principal'
  | 'evaluatedPrincipal'
  | 'command'
  | 'occurredAt'
>;

/** A job's continuation with what the audit reader found for it (S03 design §5.3). */
export type ContinuationEvidence = {
  readonly ref: ContinuationRef;
  /** The originating command's audit event; `null` when the tenant's audit has none. */
  readonly origin: ContinuationOrigin | null;
  /** The permission the originating command declares; `null` when no command has its name. */
  readonly originPermission: PermissionKey | null;
};

/** Why a continuation does not authorize a job; each denies with `CONTINUATION_INVALID`. */
export type ContinuationProblem =
  /** The job's context names no continuation. */
  | 'NO_CONTINUATION'
  /** It names no `CONTINUATIONS` entry. */
  | 'UNKNOWN_CONTINUATION'
  /** The job asks for another permission than the entry continues. */
  | 'PERMISSION_MISMATCH'
  /** The tenant's audit has no such command event. */
  | 'ORIGIN_NOT_FOUND'
  /** The event is not a user's successful, authorized controlled command. */
  | 'ORIGIN_NOT_AUTHORIZED'
  /** The originating command declares another permission than the entry continues. */
  | 'ORIGIN_PERMISSION_MISMATCH'
  /** The job does not act for the user who decided. */
  | 'ON_BEHALF_OF_MISMATCH'
  /** The decision is more than 24 h old. */
  | 'EXPIRED';

export type ContinuationInput = {
  readonly tenantId: TenantId;
  readonly principal: Extract<Principal, { type: 'SYSTEM_JOB' }>;
  readonly permission: PermissionKey;
  readonly continuation: ContinuationEvidence | undefined;
  readonly now: Instant;
};

export type ContinuationCheck =
  | { readonly valid: true; readonly onBehalfOfAccountId: string }
  | { readonly valid: false; readonly problem: ContinuationProblem };

const invalid = (problem: ContinuationProblem): ContinuationCheck => ({ valid: false, problem });

/**
 * Whether a job continues work a user command already authorized (S03-DR-044, P-15): the
 * continuation names a `CONTINUATIONS` entry for the permission asked; the originating event is the
 * same tenant's successful controlled `COMMAND` by a `USER`, with an authorization record, whose
 * command declares the entry's permission; the job acts for that user; and the event is at most
 * 24 h old.
 */
export function checkContinuation(input: ContinuationInput): ContinuationCheck {
  const { continuation, principal } = input;
  if (continuation === undefined) return invalid('NO_CONTINUATION');
  const entry = CONTINUATIONS.find((c) => c.command === continuation.ref.command);
  if (entry === undefined) return invalid('UNKNOWN_CONTINUATION');
  if (entry.permission !== input.permission) return invalid('PERMISSION_MISMATCH');
  const { origin } = continuation;
  if (origin?.tenantId !== input.tenantId) return invalid('ORIGIN_NOT_FOUND');
  if (
    origin.kind !== 'COMMAND' ||
    origin.result !== 'SUCCEEDED' ||
    !origin.controlled ||
    origin.principal.type !== 'USER' ||
    origin.evaluatedPrincipal === null
  ) {
    return invalid('ORIGIN_NOT_AUTHORIZED');
  }
  if (continuation.originPermission !== entry.permission) {
    return invalid('ORIGIN_PERMISSION_MISMATCH');
  }
  if (principal.onBehalfOf !== origin.principal.ref) return invalid('ON_BEHALF_OF_MISMATCH');
  const age = Date.parse(input.now) - Date.parse(origin.occurredAt);
  if (!(age <= CONTINUATION_MAX_AGE_MS)) return invalid('EXPIRED');
  return { valid: true, onBehalfOfAccountId: origin.principal.ref };
}

export type PrincipalGateInput = {
  readonly tenantId: TenantId;
  readonly principal: Principal;
  readonly permission: PermissionKey;
  /** The permission is controlled, or the command is (S03-DR-034). */
  readonly controlled: boolean;
  /** `SYSTEM_JOB` only. */
  readonly continuation: ContinuationEvidence | undefined;
  readonly now: Instant;
};

/** What the principal-type gate decided before any grant is read. */
export type PrincipalGate =
  | { readonly kind: 'DENY'; readonly reason: AuthzReason }
  /**
   * Allowed without user grants: an app's registered work, or a job continuing the decision of
   * `onBehalfOfAccountId`.
   */
  | { readonly kind: 'ALLOW'; readonly onBehalfOfAccountId?: string }
  /** Evaluate the account's grants; an agent also needs `agent.use` (S03-DR-043). */
  | { readonly kind: 'GRANTS'; readonly accountId: string; readonly agentUse: boolean };

const deny = (reason: AuthzReason): PrincipalGate => ({ kind: 'DENY', reason });

/**
 * The rules under which the gate lets each principal type through to its grants or continuation.
 * Rules that need an Atlassian call's context (app-context grants, metadata limits, drafts) are
 * the gateway's to apply; a domain permission under one is denied.
 */
const ADMITTING_RULES: Readonly<Record<PrincipalType, readonly PrincipalPolicyRule[]>> =
  Object.freeze({
    USER: ['IF_AUTHORIZED', 'AS_USER'],
    AGENT_ON_BEHALF_OF_USER: ['IF_AUTHORIZED', 'AS_USER'],
    APP: ['AS_APP'],
    SYSTEM_JOB: ['CONTINUATIONS_ONLY'],
  });

/** Whether a principal type can ever pass the gate under a rule. */
export function ruleAdmits(principalType: PrincipalType, rule: PrincipalPolicyRule): boolean {
  return ADMITTING_RULES[principalType].includes(rule);
}

/**
 * Step 1 of the evaluation (S03 design §5.3; S03-DR-043/044), driven by `PRINCIPAL_POLICY`:
 * controlled work is the `CONTROLLED_COMMAND` row, so agents and apps are denied it and jobs may
 * only continue it.
 */
export function principalGate(input: PrincipalGateInput): PrincipalGate {
  const { principal, permission, controlled } = input;
  if (!ruleAdmits(principal.type, permissionRule(principal.type, permission, controlled))) {
    return deny(
      principal.type === 'AGENT_ON_BEHALF_OF_USER' && controlled
        ? 'AGENT_CONTROLLED_ACTION'
        : 'PRINCIPAL_TYPE_NOT_PERMITTED',
    );
  }
  if (principal.type === 'USER') {
    return { kind: 'GRANTS', accountId: principal.accountId, agentUse: false };
  }
  if (principal.type === 'AGENT_ON_BEHALF_OF_USER') {
    return { kind: 'GRANTS', accountId: principal.accountId, agentUse: true };
  }
  // The kernel admits an app only to commands registered for its reason (S03-DR-044).
  if (principal.type === 'APP') return { kind: 'ALLOW' };
  const check = checkContinuation({ ...input, principal });
  return check.valid
    ? { kind: 'ALLOW', onBehalfOfAccountId: check.onBehalfOfAccountId }
    : deny('CONTINUATION_INVALID');
}
