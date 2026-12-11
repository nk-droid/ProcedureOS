import { ERROR_CATALOG, MESSAGES_EN } from '@procedureos/contracts';
import type { Err, ErrorCode, FieldError, Remediation } from '@procedureos/contracts';
import { KernelError, StageRejection, fieldError } from '@procedureos/kernel';
import { FitVerificationError } from '../fit/types.js';
import { BodyRejection } from './body-guard.js';

export type ErrorResponse = {
  readonly status: number;
  readonly body: Err;
  readonly headers: Readonly<Record<string, string>>;
};

export type MappedError = {
  readonly response: ErrorResponse;
  /** `false` for refusals the caller caused; `true` when the error is a defect or outage to log. */
  readonly unexpected: boolean;
};

/** Seconds a client should wait after a dependency outage before retrying. */
export const DEPENDENCY_RETRY_AFTER_SECONDS = 5;

export function errorResponse(
  code: ErrorCode,
  correlationId: string,
  extra: {
    readonly fieldErrors?: readonly FieldError[];
    readonly retryAfterSeconds?: number;
    readonly messageKey?: string;
    readonly remediation?: Remediation;
  } = {},
): ErrorResponse {
  const entry = ERROR_CATALOG[code];
  const messageKey =
    extra.messageKey !== undefined && extra.messageKey in MESSAGES_EN
      ? (extra.messageKey as keyof typeof MESSAGES_EN)
      : entry.messageKey;
  const headers: Record<string, string> = {};
  if (extra.retryAfterSeconds !== undefined) {
    headers['retry-after'] = String(Math.max(0, Math.ceil(extra.retryAfterSeconds)));
  }
  return {
    status: entry.httpStatus,
    headers,
    body: {
      ok: false,
      error: {
        code,
        message: MESSAGES_EN[messageKey],
        messageKey,
        ...(extra.fieldErrors === undefined || extra.fieldErrors.length === 0
          ? {}
          : { fieldErrors: [...extra.fieldErrors] }),
        retryable: entry.retryable,
        ...(extra.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: extra.retryAfterSeconds }),
        correlationId,
        ...(extra.remediation === undefined ? {} : { remediation: extra.remediation }),
      },
    },
  };
}

const FASTIFY_INVALID_BODY = new Set([
  'FST_ERR_CTP_INVALID_MEDIA_TYPE',
  'FST_ERR_CTP_EMPTY_JSON_BODY',
  'FST_ERR_CTP_INVALID_CONTENT_LENGTH',
  'FST_ERR_CTP_INVALID_JSON_BODY',
]);

const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;

/**
 * Maps anything thrown while serving a request to the error envelope (S02 design §4.5). Responses
 * never carry SQL, stack traces or submitted values (S02-DR-033).
 */
export function mapError(error: unknown, correlationId: string): MappedError {
  if (error instanceof BodyRejection) {
    return {
      unexpected: false,
      response: errorResponse('VALIDATION_FAILED', correlationId, {
        fieldErrors: [fieldError(error.path, error.fieldCode)],
      }),
    };
  }
  if (error instanceof FitVerificationError) {
    return error.isDependencyFailure
      ? {
          unexpected: true,
          response: errorResponse('DEPENDENCY_UNAVAILABLE', correlationId, {
            retryAfterSeconds: DEPENDENCY_RETRY_AFTER_SECONDS,
          }),
        }
      : { unexpected: false, response: errorResponse('UNAUTHENTICATED', correlationId) };
  }
  if (error instanceof StageRejection) {
    // S9 fails closed on an authorization outage; clients back off like any other outage. A
    // handler defect or contention the command bus could not retry away is logged as well.
    const outage = error.code === 'DEPENDENCY_UNAVAILABLE';
    return {
      unexpected: outage || error.code === 'INTERNAL_ERROR',
      response: errorResponse(error.code, correlationId, {
        messageKey: error.messageKey,
        fieldErrors: error.fieldErrors,
        ...(error.remediation === undefined ? {} : { remediation: error.remediation }),
        ...(outage ? { retryAfterSeconds: DEPENDENCY_RETRY_AFTER_SECONDS } : {}),
      }),
    };
  }
  if (error instanceof KernelError) {
    const retryAfterSeconds =
      error.retryAfterSeconds ??
      (error.code === 'DEPENDENCY_UNAVAILABLE' ? DEPENDENCY_RETRY_AFTER_SECONDS : undefined);
    return {
      unexpected: error.code === 'INTERNAL_ERROR' || error.code === 'DEPENDENCY_UNAVAILABLE',
      response: errorResponse(error.code, correlationId, {
        messageKey: error.messageKey,
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      }),
    };
  }
  const code = codeOf(error);
  if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return {
      unexpected: false,
      response: errorResponse('VALIDATION_FAILED', correlationId, {
        fieldErrors: [fieldError([], 'PAYLOAD_TOO_LARGE')],
      }),
    };
  }
  if (typeof code === 'string' && FASTIFY_INVALID_BODY.has(code)) {
    return {
      unexpected: false,
      response: errorResponse('VALIDATION_FAILED', correlationId, {
        fieldErrors: [fieldError([], 'INVALID_FORMAT')],
      }),
    };
  }
  return { unexpected: true, response: errorResponse('INTERNAL_ERROR', correlationId) };
}
