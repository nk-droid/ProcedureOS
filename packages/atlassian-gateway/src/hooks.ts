import type { CorrelationId, PrincipalType, Surface, TenantId } from '@procedureos/contracts';
import type { GatewayMode, GatewayOperationClass } from './policy/operation-class.js';
import type { PolicyDenyReason } from './policy/principal-policy.js';

/**
 * Observability port (S15 design §11). The gateway reports signals; the composition root turns
 * them into logs and metrics, so the package depends on no logger or metrics library. Signals
 * carry labels and IDs only: no tokens, URLs, query strings or upstream bodies.
 */

export const POLICY_VIOLATION_EVENT = 'gateway.policy_violation';
/** Counter labelled `operation_class`, `principal_type`, `reason`. */
export const POLICY_VIOLATIONS_METRIC = 'pos_gateway_policy_violations_total';

/** A denied call (S15-DR-013): security log `gateway.policy_violation` plus the counter. */
export type PolicyViolationSignal = {
  readonly event: typeof POLICY_VIOLATION_EVENT;
  readonly tenantId: TenantId;
  readonly correlationId: CorrelationId;
  readonly surface: Surface;
  readonly principalType: PrincipalType;
  readonly operationClass: GatewayOperationClass;
  readonly as: GatewayMode;
  readonly reason: PolicyDenyReason;
  readonly code: 'FORBIDDEN' | 'UNAUTHENTICATED';
};

export type GatewayHooks = {
  readonly onPolicyViolation?: (signal: PolicyViolationSignal) => void;
};

/** Calls a hook; a failing hook never changes the gateway's own outcome. */
export function emit<S>(hook: ((signal: S) => void) | undefined, signal: S): void {
  if (hook === undefined) return;
  try {
    hook(signal);
  } catch {
    // Observability must not turn a decided outcome into a different one.
  }
}
