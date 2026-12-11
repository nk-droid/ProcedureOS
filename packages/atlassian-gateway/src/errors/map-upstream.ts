import { ERROR_CATALOG } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';
import type { BreakerOutcome } from '../http/circuit-breaker.js';
import type { GatewayMode } from '../policy/operation-class.js';
import { GatewayError } from './gateway-error.js';
import type {
  HealthHint,
  RequestKind,
  UpstreamOutcome,
  UpstreamRow,
  WriteOutcome,
} from './upstream-outcome.js';

/**
 * Upstream error mapping (S15 design §5.3, S15-DR-026). One row per upstream outcome with the
 * read code and retryability, the write job outcome and the health side effect. Ambiguous writes
 * (sent, outcome unknown) are `UNKNOWN`, never `SUCCEEDED` or `FAILED_RETRYABLE`.
 */

export type UpstreamRowSpec = {
  /** Read column: `null` means the body is returned. */
  readonly read: { readonly code: ErrorCode; readonly retryable: boolean } | null;
  readonly write: WriteOutcome;
  readonly health: Readonly<Record<GatewayMode, HealthHint>>;
};

const both = (hint: HealthHint): Readonly<Record<GatewayMode, HealthHint>> => ({
  USER: hint,
  APP: hint,
});
const appOnly = (hint: HealthHint): Readonly<Record<GatewayMode, HealthHint>> => ({
  USER: 'NONE',
  APP: hint,
});

/** Design §5.3, row for row. */
export const UPSTREAM_ERROR_TABLE: Readonly<Record<UpstreamRow, UpstreamRowSpec>> = Object.freeze({
  OK: { read: null, write: 'SUCCEEDED', health: both('SUCCESS') },
  BODY_INVALID: {
    read: { code: 'SOURCE_UNAVAILABLE', retryable: true },
    write: 'UNKNOWN',
    health: both('ERROR_COUNTED'),
  },
  HTTP_400: {
    read: { code: 'PRECONDITION_FAILED', retryable: false },
    write: 'FAILED_PERMANENT',
    health: appOnly('CONFIG_GAP'),
  },
  HTTP_401: {
    read: { code: 'SOURCE_ACCESS_DENIED', retryable: false },
    write: 'FAILED_PERMANENT',
    health: appOnly('TOKEN_FAILING'),
  },
  HTTP_403: {
    read: { code: 'SOURCE_ACCESS_DENIED', retryable: false },
    write: 'FAILED_PERMANENT',
    health: appOnly('PERMISSION_GAP'),
  },
  HTTP_404: {
    read: { code: 'NOT_FOUND', retryable: false },
    write: 'FAILED_PERMANENT',
    health: both('NONE'),
  },
  HTTP_409: {
    read: { code: 'PRECONDITION_FAILED', retryable: false },
    write: 'FAILED_PERMANENT',
    health: both('NONE'),
  },
  HTTP_413: {
    read: { code: 'SOURCE_RESPONSE_TOO_LARGE', retryable: false },
    write: 'FAILED_PERMANENT',
    health: both('NONE'),
  },
  HTTP_429: {
    read: { code: 'RATE_LIMITED', retryable: true },
    write: 'FAILED_RETRYABLE',
    health: both('RATE_LIMITED'),
  },
  NOT_PROCESSED: {
    read: { code: 'SOURCE_UNAVAILABLE', retryable: true },
    write: 'FAILED_RETRYABLE',
    health: both('FAILURE'),
  },
  AMBIGUOUS: {
    read: { code: 'SOURCE_UNAVAILABLE', retryable: true },
    write: 'UNKNOWN',
    health: both('FAILURE'),
  },
  TOO_LARGE: {
    read: { code: 'SOURCE_RESPONSE_TOO_LARGE', retryable: false },
    write: 'UNKNOWN',
    health: both('NONE'),
  },
  LOCAL_RATE_LIMIT: {
    read: { code: 'RATE_LIMITED', retryable: true },
    write: 'FAILED_RETRYABLE',
    health: both('NONE'),
  },
  DEADLINE_NOT_SENT: {
    read: { code: 'SOURCE_UNAVAILABLE', retryable: true },
    write: 'FAILED_RETRYABLE',
    health: both('NONE'),
  },
  // A USER-mode job stays retryable for the same user's next request (design §5.4).
  NO_USER_TOKEN: {
    read: { code: 'UNAUTHENTICATED', retryable: false },
    write: 'FAILED_RETRYABLE',
    health: both('NONE'),
  },
  // Token availability health comes from lease age, not single calls (design §10).
  TOKEN_UNAVAILABLE: {
    read: { code: 'SOURCE_UNAVAILABLE', retryable: true },
    write: 'FAILED_RETRYABLE',
    health: both('NONE'),
  },
  HOST_NOT_ALLOWED: {
    read: { code: 'INTERNAL_ERROR', retryable: false },
    write: 'FAILED_PERMANENT',
    health: both('NONE'),
  },
});

const HTTP_ROWS: Readonly<Partial<Record<number, UpstreamRow>>> = {
  400: 'HTTP_400',
  401: 'HTTP_401',
  403: 'HTTP_403',
  404: 'HTTP_404',
  409: 'HTTP_409',
  413: 'HTTP_413',
  429: 'HTTP_429',
  503: 'NOT_PROCESSED',
};

const NOT_SENT_ROWS: Readonly<
  Record<Extract<UpstreamOutcome, { kind: 'NOT_SENT' }>['cause'], UpstreamRow>
> = {
  CONNECT_ERROR: 'NOT_PROCESSED',
  BREAKER_OPEN: 'NOT_PROCESSED',
  LOCAL_RATE_LIMIT: 'LOCAL_RATE_LIMIT',
  DEADLINE: 'DEADLINE_NOT_SENT',
  NO_USER_TOKEN: 'NO_USER_TOKEN',
  TOKEN_UNAVAILABLE: 'TOKEN_UNAVAILABLE',
  HOST_NOT_ALLOWED: 'HOST_NOT_ALLOWED',
};

/**
 * The §5.3 row of an outcome. Statuses the table does not list follow their class: any other 4xx
 * is a rejected request like 400; any other 5xx, 1xx or 3xx (redirects are never followed) is
 * ambiguous like 500.
 */
export function upstreamRow(outcome: UpstreamOutcome): UpstreamRow {
  switch (outcome.kind) {
    case 'SUCCESS':
      return outcome.bodyValid ? 'OK' : 'BODY_INVALID';
    case 'TOO_LARGE':
      return 'TOO_LARGE';
    case 'NOT_SENT':
      return NOT_SENT_ROWS[outcome.cause];
    case 'NO_RESPONSE':
      return 'AMBIGUOUS';
    case 'HTTP_ERROR': {
      const listed = HTTP_ROWS[outcome.status];
      if (listed !== undefined) return listed;
      return outcome.status >= 400 && outcome.status < 500 ? 'HTTP_400' : 'AMBIGUOUS';
    }
  }
}

/** What the breaker learns: only 5xx, timeouts and network failures count against the upstream. */
function breakerOutcome(outcome: UpstreamOutcome): BreakerOutcome {
  switch (outcome.kind) {
    case 'SUCCESS':
    case 'TOO_LARGE':
      return 'SUCCESS';
    case 'HTTP_ERROR':
      return outcome.status >= 500 ? 'FAILURE' : 'SUCCESS';
    case 'NOT_SENT':
      return outcome.cause === 'CONNECT_ERROR' ? 'FAILURE' : 'NEUTRAL';
    case 'NO_RESPONSE':
      return 'FAILURE';
  }
}

const INLINE_RETRY_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);

/** S15-DR-021: interactive reads retry inline only on 429/502/503/504 and network errors. */
function inlineRetryable(outcome: UpstreamOutcome): boolean {
  switch (outcome.kind) {
    case 'HTTP_ERROR':
      return INLINE_RETRY_STATUSES.has(outcome.status);
    case 'NOT_SENT':
      return outcome.cause === 'CONNECT_ERROR';
    case 'NO_RESPONSE':
      return true;
    case 'SUCCESS':
    case 'TOO_LARGE':
      return false;
  }
}

export type UpstreamSuccess = {
  readonly ok: true;
  readonly row: 'OK';
  /** Writes only. */
  readonly writeOutcome?: 'SUCCEEDED';
  /** Writes only: the synchronous 2xx is the acknowledgment (design §4.6). */
  readonly acknowledgment?: 'SYNC_RESPONSE';
  readonly health: HealthHint;
  readonly breaker: BreakerOutcome;
};

export type UpstreamFailure = {
  readonly ok: false;
  readonly row: UpstreamRow;
  readonly kind: RequestKind;
  /** Read column code; `EXTERNAL_RESULT_UNKNOWN` for an `UNKNOWN` write. */
  readonly code: ErrorCode;
  readonly messageKey: (typeof ERROR_CATALOG)[ErrorCode]['messageKey'];
  readonly retryable: boolean;
  /** Writes only. */
  readonly writeOutcome?: Exclude<WriteOutcome, 'SUCCEEDED'>;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly health: HealthHint;
  readonly breaker: BreakerOutcome;
  /** May an interactive read retry this inline? Always false for writes. */
  readonly inlineRetry: boolean;
};

export type UpstreamMapping = UpstreamSuccess | UpstreamFailure;

export type MapUpstreamOptions = {
  readonly kind: RequestKind;
  /** The mode the call ran as; app-mode 400/401/403 carry health hints. */
  readonly as: GatewayMode;
};

/** Maps one upstream outcome per design §5.3. Takes no upstream text, so none can leak. */
export function mapUpstream(
  outcome: UpstreamOutcome,
  options: MapUpstreamOptions,
): UpstreamMapping {
  const row = upstreamRow(outcome);
  const spec = UPSTREAM_ERROR_TABLE[row];
  const health = spec.health[options.as];
  const breaker = breakerOutcome(outcome);
  const isWrite = options.kind === 'WRITE';

  if (spec.read === null) {
    return {
      ok: true,
      row: 'OK',
      ...(isWrite ? { writeOutcome: 'SUCCEEDED', acknowledgment: 'SYNC_RESPONSE' } : {}),
      health,
      breaker,
    } as const;
  }

  const writeOutcome = spec.write === 'SUCCEEDED' ? 'UNKNOWN' : spec.write;
  const code: ErrorCode =
    isWrite && writeOutcome === 'UNKNOWN' ? 'EXTERNAL_RESULT_UNKNOWN' : spec.read.code;
  const retryable = isWrite ? writeOutcome !== 'FAILED_PERMANENT' : spec.read.retryable;
  const httpStatus =
    outcome.kind === 'SUCCESS' || outcome.kind === 'TOO_LARGE' || outcome.kind === 'HTTP_ERROR'
      ? outcome.status
      : undefined;
  const retryAfterMs =
    outcome.kind === 'HTTP_ERROR' || outcome.kind === 'NOT_SENT' ? outcome.retryAfterMs : undefined;
  return {
    ok: false,
    row,
    kind: options.kind,
    code,
    messageKey: ERROR_CATALOG[code].messageKey,
    retryable,
    ...(isWrite ? { writeOutcome } : {}),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    health,
    breaker,
    inlineRetry: !isWrite && inlineRetryable(outcome),
  };
}

/** `RATE_LIMITED` always carries a wait (S00 §10); at least 1 s when the upstream named none. */
function retryAfterSeconds(failure: UpstreamFailure): number | undefined {
  if (failure.code !== 'RATE_LIMITED') return undefined;
  return Math.max(1, Math.ceil((failure.retryAfterMs ?? 0) / 1_000));
}

/** The client-safe error for a failed mapping; its message is the catalog text only. */
export function upstreamError(
  failure: UpstreamFailure,
  extra: { readonly upstreamRequestId?: string; readonly cause?: unknown } = {},
): GatewayError {
  const seconds = retryAfterSeconds(failure);
  return new GatewayError(failure.code, {
    ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
    ...(extra.cause === undefined ? {} : { cause: extra.cause }),
    detail: {
      row: failure.row,
      health: failure.health,
      ...(failure.writeOutcome === undefined ? {} : { writeOutcome: failure.writeOutcome }),
      ...(failure.httpStatus === undefined ? {} : { httpStatus: failure.httpStatus }),
      ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
      ...(extra.upstreamRequestId === undefined
        ? {}
        : { upstreamRequestId: extra.upstreamRequestId }),
    },
  });
}
