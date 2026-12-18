import { ERROR_CATALOG, MESSAGES_EN } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';
import type { PolicyDenyReason } from '../policy/principal-policy.js';
import type { HealthHint, UpstreamRow, WriteOutcome } from './upstream-outcome.js';

/** Safe, structured detail for logs and receipts; never upstream body text. */
export type GatewayErrorDetail = {
  /** Set when the principal policy denied the call before any I/O. */
  readonly policyReason?: PolicyDenyReason;
  /** The design §5.3 row the upstream outcome fell into. */
  readonly row?: UpstreamRow;
  /** Job outcome for a write (design §5.3 write column). */
  readonly writeOutcome?: WriteOutcome;
  readonly health?: HealthHint;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  /** Upstream support ID (`x-arequestid`), for debug logs only. */
  readonly upstreamRequestId?: string;
};

export type GatewayErrorOptions = {
  readonly retryAfterSeconds?: number;
  readonly detail?: GatewayErrorDetail;
  readonly cause?: unknown;
};

/**
 * A gateway failure mapped to a catalog code (S00 §10, S15 design §5.3). `message` is the static
 * English text for `messageKey`, so nothing an upstream returned can reach a client or a log.
 */
export class GatewayError extends Error {
  readonly code: ErrorCode;
  readonly messageKey: (typeof ERROR_CATALOG)[ErrorCode]['messageKey'];
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  readonly detail: GatewayErrorDetail;

  constructor(code: ErrorCode, options: GatewayErrorOptions = {}) {
    const entry = ERROR_CATALOG[code];
    super(
      MESSAGES_EN[entry.messageKey],
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'GatewayError';
    this.code = code;
    this.messageKey = entry.messageKey;
    this.retryable = entry.retryable;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.detail = Object.freeze({ ...options.detail });
  }
}

/**
 * A call made with a sample-workspace context (judge path A2). Sample tenants are served by fixture
 * ports only; reaching the gateway with one is a wiring defect, refused before any I/O so no
 * persona can ever reach the real site.
 */
export class SampleWorkspaceCallError extends GatewayError {
  constructor() {
    super('INTERNAL_ERROR');
    this.name = 'SampleWorkspaceCallError';
  }
}
