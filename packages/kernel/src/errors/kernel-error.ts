import { ERROR_CATALOG } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';

export type KernelErrorOptions = {
  /** Overrides the catalog message key; must start with `pos.`. */
  readonly messageKey?: `pos.${string}`;
  readonly retryAfterSeconds?: number;
  readonly cause?: unknown;
};

/**
 * An infrastructure failure the kernel maps to a catalog code (S02 design §4.5), e.g. a pool
 * timeout → `DEPENDENCY_UNAVAILABLE`. `message` is for logs; clients see the catalog text only.
 */
export class KernelError extends Error {
  readonly code: ErrorCode;
  readonly messageKey: `pos.${string}`;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: ErrorCode, message: string, options: KernelErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'KernelError';
    this.code = code;
    this.messageKey = options.messageKey ?? ERROR_CATALOG[code].messageKey;
    this.retryable = ERROR_CATALOG[code].retryable;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}
