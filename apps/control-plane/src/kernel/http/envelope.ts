import { ERROR_CATALOG } from '@procedureos/contracts';
import type { Err, ErrorCode, FieldError, Ok } from '@procedureos/contracts';

const DEFAULT_MESSAGES: Partial<Record<ErrorCode, string>> = {
  UNAUTHENTICATED: 'The request could not be authenticated.',
  VALIDATION_FAILED: 'The request is invalid.',
  NOT_FOUND: 'The requested resource was not found.',
  DEPENDENCY_UNAVAILABLE: 'A required service is temporarily unavailable. Try again shortly.',
  INTERNAL_ERROR: 'An unexpected error occurred.',
};

export function ok<T>(result: T, correlationId: string): Ok<T> {
  return { ok: true, result, correlationId };
}

export function err(
  code: ErrorCode,
  correlationId: string,
  extra: { fieldErrors?: FieldError[]; retryAfterSeconds?: number } = {},
): { status: number; body: Err } {
  const entry = ERROR_CATALOG[code];
  return {
    status: entry.httpStatus,
    body: {
      ok: false,
      error: {
        code,
        message: DEFAULT_MESSAGES[code] ?? 'The request failed.',
        messageKey: entry.messageKey,
        ...(extra.fieldErrors ? { fieldErrors: extra.fieldErrors } : {}),
        retryable: entry.retryable,
        ...(extra.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: extra.retryAfterSeconds }),
        correlationId,
      },
    },
  };
}
