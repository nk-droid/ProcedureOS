import type {
  CorrelationId,
  ErrorCode,
  PrincipalType,
  Surface,
  TenantId,
} from '@procedureos/contracts';
import type { GatewayTransportKind } from './call.js';
import type { HealthHint, UpstreamRow } from './errors/upstream-outcome.js';
import type { BreakerState } from './http/circuit-breaker.js';
import type { GatewayMode, GatewayOperationClass } from './policy/operation-class.js';
import type { PolicyDenyReason } from './policy/principal-policy.js';
import type { AtlassianProduct } from './transport/transport.js';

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

export const REQUEST_EVENT = 'gateway.request';

/**
 * One upstream attempt (design §5.2, §11): log `gateway.request`, `pos_gateway_requests_total`
 * and `pos_gateway_request_duration_ms`. `health` feeds passive adapter health.
 */
export type GatewayRequestSignal = {
  readonly event: typeof REQUEST_EVENT;
  readonly tenantId: TenantId;
  readonly correlationId: CorrelationId;
  readonly product: AtlassianProduct;
  readonly operation: string;
  readonly operationClass: GatewayOperationClass;
  readonly as: GatewayMode;
  readonly transport: GatewayTransportKind;
  /** 0-based. */
  readonly attempt: number;
  /** `ok`, or the catalog code the attempt mapped to. */
  readonly outcome: 'ok' | ErrorCode;
  readonly row: UpstreamRow;
  readonly httpStatus?: number;
  readonly health: HealthHint;
  readonly durationMs: number;
  /** Debug only, for Atlassian support. */
  readonly upstreamRequestId?: string;
  /** The user a `SYSTEM_JOB` acts for, when named. */
  readonly onBehalfOf?: string;
};

/** `pos_gateway_rate_limited_total{product, source}`. */
export type RateLimitedSignal = {
  readonly tenantId: TenantId;
  readonly product: AtlassianProduct;
  readonly source: 'upstream' | 'local';
};

/** `pos_gateway_breaker_state{product}` (tenant hashed by the sink). */
export type BreakerTransitionSignal = {
  readonly tenantId: TenantId;
  readonly product: AtlassianProduct;
  readonly from: BreakerState;
  readonly to: BreakerState;
};

export type GatewayHooks = {
  readonly onPolicyViolation?: (signal: PolicyViolationSignal) => void;
  readonly onRequest?: (signal: GatewayRequestSignal) => void;
  readonly onRateLimited?: (signal: RateLimitedSignal) => void;
  readonly onBreakerTransition?: (signal: BreakerTransitionSignal) => void;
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
