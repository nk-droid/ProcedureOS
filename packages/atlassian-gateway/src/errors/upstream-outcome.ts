import type { IntegrationJobStatus } from '@procedureos/contracts';
import type { TransportRefusalReason } from '../transport/transport.js';

/**
 * What happened to one upstream attempt, as the HTTP core observed it (S15 design §5.3 rows).
 * Carries no upstream body: error bodies are never read and success bodies stay in the core.
 */
export type UpstreamOutcome =
  /** 2xx whose body was read within the size cap; `bodyValid` is the schema verdict. */
  | { readonly kind: 'SUCCESS'; readonly status: number; readonly bodyValid: boolean }
  /** 2xx whose body passed the size cap; the stream was aborted. */
  | { readonly kind: 'TOO_LARGE'; readonly status: number }
  /** Any status outside 2xx. `retryAfterMs` comes from a parsed `Retry-After` header. */
  | { readonly kind: 'HTTP_ERROR'; readonly status: number; readonly retryAfterMs?: number }
  /** Nothing reached the upstream, or (a transport refusal) nothing was processed. */
  | {
      readonly kind: 'NOT_SENT';
      readonly cause:
        'CONNECT_ERROR' | 'BREAKER_OPEN' | 'LOCAL_RATE_LIMIT' | 'DEADLINE' | TransportRefusalReason;
      readonly retryAfterMs?: number;
    }
  /** Sent, but no complete response arrived. */
  | { readonly kind: 'NO_RESPONSE'; readonly cause: 'TIMEOUT' | 'RESET' };

export type RequestKind = 'READ' | 'WRITE';

/** Rows of the design §5.3 table, plus gateway-local rows. */
export const UPSTREAM_ROWS = [
  'OK',
  'BODY_INVALID',
  'HTTP_400',
  'HTTP_401',
  'HTTP_403',
  'HTTP_404',
  'HTTP_409',
  'HTTP_413',
  'HTTP_429',
  /** 503, connect error, breaker open: the request was not sent or not processed. */
  'NOT_PROCESSED',
  /** 500, 502, 504, timeout or reset after send. */
  'AMBIGUOUS',
  /** A 2xx body passed the size cap. */
  'TOO_LARGE',
  /** Gateway-local, not in §5.3: the tenant's own bucket or the concurrency cap refused. */
  'LOCAL_RATE_LIMIT',
  /** Gateway-local, not in §5.3: the call's deadline passed before anything was sent. */
  'DEADLINE_NOT_SENT',
  /** Gateway-local: a USER call without a user token (E-01); never retried as the app. */
  'NO_USER_TOKEN',
  /** Gateway-local: no usable token or lease, or the token expired mid-request (S15-DR-059). */
  'TOKEN_UNAVAILABLE',
  /** Gateway-local: the derived URL fell outside the Atlassian host allow-list (S15-DR-019). */
  'HOST_NOT_ALLOWED',
] as const;
export type UpstreamRow = (typeof UPSTREAM_ROWS)[number];

/** Job outcome of a write attempt (design §5.3 write column, §6.2). */
export type WriteOutcome = Extract<
  IntegrationJobStatus,
  'SUCCEEDED' | 'FAILED_RETRYABLE' | 'FAILED_PERMANENT' | 'UNKNOWN'
>;

/**
 * Health side effect the integration module applies to `adapter_health` (design §3.4, §5.3).
 * The gateway only reports it; it never writes health itself.
 */
export const HEALTH_HINTS = [
  'SUCCESS',
  /** 2xx with a body that failed schema validation. */
  'ERROR_COUNTED',
  /** 400 as the app: configuration does not match the site. */
  'CONFIG_GAP',
  /** 401 as the app: `token_availability` FAILING. */
  'TOKEN_FAILING',
  /** 403 as the app: record a permission gap. */
  'PERMISSION_GAP',
  /** 429: rate-limit counter. */
  'RATE_LIMITED',
  /** 5xx, network failure or open breaker. */
  'FAILURE',
  'NONE',
] as const;
export type HealthHint = (typeof HEALTH_HINTS)[number];
