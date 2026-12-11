import { isCorrelationId, isErrorCode } from '@procedureos/contracts';
import type {
  CommandEnvelope,
  ExpectedRevision,
  FieldError,
  Ok,
  PageRequest,
  QueryEnvelope,
  Remediation,
} from '@procedureos/contracts';
import { PosError } from './errors.js';

/**
 * Request envelopes (S00 §8.5/8.6) and response parsing (§8.7). Production validates responses
 * at the envelope level only (design §4.2); result schemas run in development and test builds
 * through `PosClientOptions.validateResult`.
 */

export const SCHEMA_VERSION = '1';

export function buildQueryEnvelope<P extends Record<string, unknown>>(
  query: string,
  params: P,
  page?: PageRequest,
): QueryEnvelope<P> {
  return { query, schemaVersion: SCHEMA_VERSION, params, ...(page === undefined ? {} : { page }) };
}

export function buildCommandEnvelope<P extends Record<string, unknown>>(
  command: string,
  payload: P,
  ids: {
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly expected?: readonly ExpectedRevision[];
  },
): CommandEnvelope<P> {
  return {
    command,
    schemaVersion: SCHEMA_VERSION,
    commandId: ids.commandId,
    idempotencyKey: ids.idempotencyKey,
    ...(ids.expected === undefined || ids.expected.length === 0
      ? {}
      : { expected: [...ids.expected] }),
    payload,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function badResponse(correlationId: string, httpStatus: number | undefined, detail: string) {
  return new PosError({
    code: 'BAD_RESPONSE',
    message: `Unexpected response from the control plane: ${detail}`,
    retryable: true,
    correlationId,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}

function bodyOf(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Parses a transport response into an `Ok` envelope or throws a `PosError`. The envelope `ok` flag
 * is authoritative, not the HTTP status, because the bridge may transform non-2xx statuses
 * (S01 OQ-08) [VERIFY: SPK-01 Q09].
 */
export function parseResponse(
  response: { readonly status?: number; readonly body: unknown },
  proposedCorrelationId: string,
): Ok<unknown> {
  const httpStatus = response.status;
  const body = bodyOf(response.body);
  if (!isRecord(body) || typeof body['ok'] !== 'boolean') {
    throw badResponse(proposedCorrelationId, httpStatus, 'not an envelope');
  }
  if (body['ok']) {
    const correlationId = body['correlationId'];
    if (!('result' in body) || typeof correlationId !== 'string') {
      throw badResponse(proposedCorrelationId, httpStatus, 'incomplete success envelope');
    }
    const revisions = body['revisions'];
    return {
      ok: true,
      result: body['result'],
      correlationId,
      ...(isRecord(revisions) ? { revisions: revisions as Record<string, number> } : {}),
    };
  }
  throw errorFromEnvelope(body['error'], proposedCorrelationId, httpStatus);
}

function errorFromEnvelope(
  error: unknown,
  proposedCorrelationId: string,
  httpStatus: number | undefined,
): PosError {
  if (!isRecord(error) || typeof error['code'] !== 'string' || !isErrorCode(error['code'])) {
    return badResponse(proposedCorrelationId, httpStatus, 'unknown error envelope');
  }
  const correlationId =
    typeof error['correlationId'] === 'string' && isCorrelationId(error['correlationId'])
      ? error['correlationId']
      : proposedCorrelationId;
  const retryAfter = error['retryAfterSeconds'];
  const fieldErrors = error['fieldErrors'];
  const remediation = error['remediation'];
  return new PosError({
    code: error['code'],
    message: typeof error['message'] === 'string' ? error['message'] : error['code'],
    retryable: error['retryable'] === true,
    correlationId,
    ...(typeof error['messageKey'] === 'string' ? { messageKey: error['messageKey'] } : {}),
    ...(Array.isArray(fieldErrors) ? { fieldErrors: fieldErrors as FieldError[] } : {}),
    ...(isRecord(remediation) && typeof remediation['messageKey'] === 'string'
      ? { remediation: remediation as Remediation }
      : {}),
    ...(typeof retryAfter === 'number' && retryAfter >= 0
      ? { retryAfterMs: retryAfter * 1000 }
      : {}),
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
}
