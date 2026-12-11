import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { POLICY_VIOLATION_EVENT, emit } from '../hooks.js';
import type { GatewayHooks } from '../hooks.js';
import { evaluatePolicy, policyGrant } from './principal-policy.js';
import type { PolicyAllow, PolicyFacts, PolicyRequirement } from './principal-policy.js';

/** Facts other modules own; token availability always comes from the trusted context. */
export type ResolvedPolicyFacts = Omit<PolicyFacts, 'userTokenAvailable'>;

/**
 * Resolves the facts one call needs: S05's `AppReadScopeRegistry` for register scopes, the
 * integration module's connection rules, the tenant's opt-ins. It is called only for combinations
 * the table allows and receives just the requirements of that cell.
 */
export type PolicyFactsProvider = (
  call: GatewayCall,
  required: readonly PolicyRequirement[],
) => Promise<ResolvedPolicyFacts>;

/**
 * Evaluates the policy for a call with resolved facts. A denial emits `gateway.policy_violation`
 * and throws `FORBIDDEN`, or `UNAUTHENTICATED` for a missing user token.
 */
export function enforcePolicy(
  call: GatewayCall,
  facts: PolicyFacts,
  hooks: GatewayHooks = {},
): PolicyAllow {
  const decision = evaluatePolicy(call.ctx.principal, call, facts);
  if (decision.allowed) return decision;
  emit(hooks.onPolicyViolation, {
    event: POLICY_VIOLATION_EVENT,
    tenantId: call.ctx.tenantId,
    correlationId: call.ctx.correlationId,
    surface: call.ctx.surface,
    principalType: call.ctx.principal.type,
    operationClass: call.operationClass,
    as: call.as,
    reason: decision.reason,
    code: decision.code,
  });
  throw new GatewayError(decision.code, { detail: { policyReason: decision.reason } });
}

/**
 * The policy step of the request pipeline (design §5.2): table check, then only the facts that
 * cell requires, then evaluation. Runs before any upstream I/O. Without a provider every
 * fact-dependent cell denies. A provider failure is `DEPENDENCY_UNAVAILABLE`, never an allow.
 */
export async function authorizeCall(
  call: GatewayCall,
  provider: PolicyFactsProvider | undefined,
  hooks: GatewayHooks = {},
): Promise<PolicyAllow> {
  const cell = policyGrant(call.ctx.principal.type, call.operationClass, call.as);
  let resolved: ResolvedPolicyFacts = {};
  if (cell !== undefined && cell.requires.length > 0 && provider !== undefined) {
    try {
      resolved = await provider(call, cell.requires);
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      throw new GatewayError('DEPENDENCY_UNAVAILABLE', { cause: error });
    }
  }
  return enforcePolicy(call, { ...resolved, userTokenAvailable: call.ctx.tokens.user }, hooks);
}
