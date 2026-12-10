import { ERROR_CATALOG, MESSAGES_EN } from '@procedureos/contracts';
import type { Err, ErrorCode, FieldError, Ok } from '@procedureos/contracts';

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
        message: MESSAGES_EN[entry.messageKey],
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
