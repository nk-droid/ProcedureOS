import { PRINCIPAL_POLICY } from '@procedureos/contracts';
import type {
  AtlassianOperationClass,
  AuthzReason,
  PermissionKey,
  Principal,
  PrincipalPolicyRule,
  PrincipalType,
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

export type PrincipalGateInput = {
  readonly principal: Principal;
  readonly permission: PermissionKey;
  /** The permission is controlled, or the command is (S03-DR-034). */
  readonly controlled: boolean;
};

/** What the principal-type gate decided before any grant is read. */
export type PrincipalGate =
  | { readonly kind: 'DENY'; readonly reason: AuthzReason }
  /** Allowed without user grants: an app's registered work. */
  | { readonly kind: 'ALLOW' }
  /** Evaluate the account's grants; an agent also needs `agent.use` (S03-DR-043). */
  | { readonly kind: 'GRANTS'; readonly accountId: string; readonly agentUse: boolean };

const deny = (reason: AuthzReason): PrincipalGate => ({ kind: 'DENY', reason });

/**
 * Step 1 of the evaluation (S03 design §5.3; S03-DR-043/044), driven by `PRINCIPAL_POLICY`:
 * controlled work is the `CONTROLLED_COMMAND` row, so agents and apps are denied it and jobs may
 * only continue it. Rules that need an Atlassian call's context (grants, metadata limits, drafts)
 * are the gateway's to apply and deny here.
 */
export function principalGate(input: PrincipalGateInput): PrincipalGate {
  const { principal, permission, controlled } = input;
  const rule = permissionRule(principal.type, permission, controlled);
  if (rule === 'DENIED') {
    return deny(
      principal.type === 'AGENT_ON_BEHALF_OF_USER' && controlled
        ? 'AGENT_CONTROLLED_ACTION'
        : 'PRINCIPAL_TYPE_NOT_PERMITTED',
    );
  }
  if (rule === 'IF_AUTHORIZED' || rule === 'AS_USER') {
    if (principal.type === 'USER') {
      return { kind: 'GRANTS', accountId: principal.accountId, agentUse: false };
    }
    if (principal.type === 'AGENT_ON_BEHALF_OF_USER') {
      return { kind: 'GRANTS', accountId: principal.accountId, agentUse: true };
    }
  }
  // The kernel admits an app only to commands registered for its reason (S03-DR-044).
  if (rule === 'AS_APP' && principal.type === 'APP') return { kind: 'ALLOW' };
  if (rule === 'CONTINUATIONS_ONLY') {
    // A continuation must reference the user's ALLOW decision; contexts carry none yet.
    return deny('CONTINUATION_INVALID');
  }
  return deny('PRINCIPAL_TYPE_NOT_PERMITTED');
}
