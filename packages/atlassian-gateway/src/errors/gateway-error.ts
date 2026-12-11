import { ERROR_CATALOG, MESSAGES_EN } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';
import type { PolicyDenyReason } from '../policy/principal-policy.js';

/** Safe, structured detail for logs and receipts; never upstream body text. */
export type GatewayErrorDetail = {
  readonly policyReason?: PolicyDenyReason;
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
