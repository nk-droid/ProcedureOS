import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, MESSAGES_EN } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';
import type { GatewayMode } from '../policy/operation-class.js';
import { GatewayError } from './gateway-error.js';
import { UPSTREAM_ERROR_TABLE, mapUpstream, upstreamError, upstreamRow } from './map-upstream.js';
import type { UpstreamMapping } from './map-upstream.js';
import { UPSTREAM_ROWS } from './upstream-outcome.js';
import type { HealthHint, RequestKind, UpstreamOutcome, WriteOutcome } from './upstream-outcome.js';

type Expected = {
  readonly read: readonly [ErrorCode, boolean] | 'ok';
  readonly write: WriteOutcome;
  readonly health: HealthHint | { readonly appOnly: HealthHint };
};

const http = (status: number, retryAfterMs?: number): UpstreamOutcome => ({
  kind: 'HTTP_ERROR',
  status,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
});

/** Design §5.3 transcribed by hand, one entry per outcome the table names. */
const DESIGN_TABLE: readonly (readonly [string, UpstreamOutcome, Expected])[] = [
  [
    '2xx, body valid',
    { kind: 'SUCCESS', status: 200, bodyValid: true },
    { read: 'ok', write: 'SUCCEEDED', health: 'SUCCESS' },
  ],
  [
    '2xx, body invalid',
    { kind: 'SUCCESS', status: 200, bodyValid: false },
    { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'ERROR_COUNTED' },
  ],
  [
    '400',
    http(400),
    {
      read: ['PRECONDITION_FAILED', false],
      write: 'FAILED_PERMANENT',
      health: { appOnly: 'CONFIG_GAP' },
    },
  ],
  [
    '401',
    http(401),
    {
      read: ['SOURCE_ACCESS_DENIED', false],
      write: 'FAILED_PERMANENT',
      health: { appOnly: 'TOKEN_FAILING' },
    },
  ],
  [
    '403',
    http(403),
    {
      read: ['SOURCE_ACCESS_DENIED', false],
      write: 'FAILED_PERMANENT',
      health: { appOnly: 'PERMISSION_GAP' },
    },
  ],
  ['404', http(404), { read: ['NOT_FOUND', false], write: 'FAILED_PERMANENT', health: 'NONE' }],
  [
    '409',
    http(409),
    { read: ['PRECONDITION_FAILED', false], write: 'FAILED_PERMANENT', health: 'NONE' },
  ],
  [
    '413',
    http(413),
    { read: ['SOURCE_RESPONSE_TOO_LARGE', false], write: 'FAILED_PERMANENT', health: 'NONE' },
  ],
  [
    '429',
    http(429, 2_000),
    { read: ['RATE_LIMITED', true], write: 'FAILED_RETRYABLE', health: 'RATE_LIMITED' },
  ],
  [
    '503',
    http(503),
    { read: ['SOURCE_UNAVAILABLE', true], write: 'FAILED_RETRYABLE', health: 'FAILURE' },
  ],
  [
    'connect error',
    { kind: 'NOT_SENT', cause: 'CONNECT_ERROR' },
    { read: ['SOURCE_UNAVAILABLE', true], write: 'FAILED_RETRYABLE', health: 'FAILURE' },
  ],
  [
    'breaker open',
    { kind: 'NOT_SENT', cause: 'BREAKER_OPEN' },
    { read: ['SOURCE_UNAVAILABLE', true], write: 'FAILED_RETRYABLE', health: 'FAILURE' },
  ],
  ['500', http(500), { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'FAILURE' }],
  ['502', http(502), { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'FAILURE' }],
  ['504', http(504), { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'FAILURE' }],
  [
    'timeout after send',
    { kind: 'NO_RESPONSE', cause: 'TIMEOUT' },
    { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'FAILURE' },
  ],
  [
    'reset after send',
    { kind: 'NO_RESPONSE', cause: 'RESET' },
    { read: ['SOURCE_UNAVAILABLE', true], write: 'UNKNOWN', health: 'FAILURE' },
  ],
  [
    'response exceeds size cap',
    { kind: 'TOO_LARGE', status: 200 },
    { read: ['SOURCE_RESPONSE_TOO_LARGE', false], write: 'UNKNOWN', health: 'NONE' },
  ],
];

type Observed = {
  readonly label: string;
  readonly ok: boolean;
  readonly code: ErrorCode | null;
  readonly retryable: boolean | null;
  readonly messageKey: string | null;
  readonly message: string | null;
  readonly writeOutcome: WriteOutcome | null;
  readonly health: HealthHint;
};

const observe = (label: string, mapping: UpstreamMapping): Observed =>
  mapping.ok
    ? {
        label,
        ok: true,
        code: null,
        retryable: null,
        messageKey: null,
        message: null,
        writeOutcome: mapping.writeOutcome ?? null,
        health: mapping.health,
      }
    : {
        label,
        ok: false,
        code: mapping.code,
        retryable: mapping.retryable,
        messageKey: mapping.messageKey,
        message: upstreamError(mapping).message,
        writeOutcome: mapping.writeOutcome ?? null,
        health: mapping.health,
      };

function expectedFor(
  label: string,
  expected: Expected,
  kind: RequestKind,
  as: GatewayMode,
): Observed {
  const health =
    typeof expected.health === 'string'
      ? expected.health
      : as === 'APP'
        ? expected.health.appOnly
        : 'NONE';
  const writeOutcome = kind === 'WRITE' ? expected.write : null;
  if (expected.read === 'ok') {
    return {
      label,
      ok: true,
      code: null,
      retryable: null,
      messageKey: null,
      message: null,
      writeOutcome,
      health,
    };
  }
  const code: ErrorCode =
    kind === 'WRITE' && expected.write === 'UNKNOWN' ? 'EXTERNAL_RESULT_UNKNOWN' : expected.read[0];
  const retryable = kind === 'WRITE' ? expected.write !== 'FAILED_PERMANENT' : expected.read[1];
  const messageKey = ERROR_CATALOG[code].messageKey;
  return {
    label,
    ok: false,
    code,
    retryable,
    messageKey,
    message: MESSAGES_EN[messageKey],
    writeOutcome,
    health,
  };
}

describe('mapUpstream (design §5.3, S15-AC-008)', () => {
  it('matches every row for reads and writes, as user and as app', () => {
    const observed: Observed[] = [];
    const expected: Observed[] = [];
    for (const [label, outcome, row] of DESIGN_TABLE) {
      for (const kind of ['READ', 'WRITE'] as const) {
        for (const as of ['USER', 'APP'] as const) {
          const key = `${label} ${kind} as ${as}`;
          observed.push(observe(key, mapUpstream(outcome, { kind, as })));
          expected.push(expectedFor(key, row, kind, as));
        }
      }
    }
    expect(observed).toHaveLength(DESIGN_TABLE.length * 4);
    expect(observed).toEqual(expected);
  });

  it('acknowledges a successful write with the synchronous response', () => {
    expect(
      mapUpstream({ kind: 'SUCCESS', status: 201, bodyValid: true }, { kind: 'WRITE', as: 'APP' }),
    ).toEqual({
      ok: true,
      row: 'OK',
      writeOutcome: 'SUCCEEDED',
      acknowledgment: 'SYNC_RESPONSE',
      health: 'SUCCESS',
      breaker: 'SUCCESS',
    });
  });

  it('never reports a schema-invalid 2xx write as success', () => {
    const mapping = mapUpstream(
      { kind: 'SUCCESS', status: 200, bodyValid: false },
      { kind: 'WRITE', as: 'APP' },
    );
    expect(mapping).toMatchObject({
      ok: false,
      writeOutcome: 'UNKNOWN',
      code: 'EXTERNAL_RESULT_UNKNOWN',
    });
  });

  it('maps statuses the table does not list by their class', () => {
    const rows = [405, 410, 422, 451, 501, 505, 599, 301, 304, 100].map((status) =>
      upstreamRow(http(status)),
    );
    expect(rows).toEqual([
      'HTTP_400',
      'HTTP_400',
      'HTTP_400',
      'HTTP_400',
      'AMBIGUOUS',
      'AMBIGUOUS',
      'AMBIGUOUS',
      'AMBIGUOUS',
      'AMBIGUOUS',
      'AMBIGUOUS',
    ]);
  });

  it('maps gateway-local refusals as not sent', () => {
    const local = mapUpstream(
      { kind: 'NOT_SENT', cause: 'LOCAL_RATE_LIMIT', retryAfterMs: 1_500 },
      { kind: 'WRITE', as: 'APP' },
    );
    expect(local).toMatchObject({
      code: 'RATE_LIMITED',
      writeOutcome: 'FAILED_RETRYABLE',
      retryAfterMs: 1_500,
      health: 'NONE',
      breaker: 'NEUTRAL',
    });
    const late = mapUpstream({ kind: 'NOT_SENT', cause: 'DEADLINE' }, { kind: 'READ', as: 'USER' });
    expect(late).toMatchObject({ code: 'SOURCE_UNAVAILABLE', retryable: true, health: 'NONE' });
  });

  it('maps transport refusals as not processed and never against the breaker', () => {
    const map = (cause: 'NO_USER_TOKEN' | 'TOKEN_UNAVAILABLE' | 'HOST_NOT_ALLOWED') => ({
      read: mapUpstream({ kind: 'NOT_SENT', cause }, { kind: 'READ', as: 'USER' }),
      write: mapUpstream({ kind: 'NOT_SENT', cause }, { kind: 'WRITE', as: 'APP' }),
    });
    const quiet = { health: 'NONE', breaker: 'NEUTRAL', inlineRetry: false };
    // E-01: a missing user token is UNAUTHENTICATED; the user's next request may retry the job.
    expect(map('NO_USER_TOKEN')).toMatchObject({
      read: { row: 'NO_USER_TOKEN', code: 'UNAUTHENTICATED', retryable: false, ...quiet },
      write: { code: 'UNAUTHENTICATED', writeOutcome: 'FAILED_RETRYABLE', ...quiet },
    });
    // S15-DR-059: no lease, or a token that expired mid-request, leaves the job retryable.
    expect(map('TOKEN_UNAVAILABLE')).toMatchObject({
      read: { row: 'TOKEN_UNAVAILABLE', code: 'SOURCE_UNAVAILABLE', retryable: true, ...quiet },
      write: { code: 'SOURCE_UNAVAILABLE', writeOutcome: 'FAILED_RETRYABLE', ...quiet },
    });
    expect(map('HOST_NOT_ALLOWED')).toMatchObject({
      read: { row: 'HOST_NOT_ALLOWED', code: 'INTERNAL_ERROR', retryable: false, ...quiet },
      write: { writeOutcome: 'FAILED_PERMANENT', retryable: false, ...quiet },
    });
  });

  it('has a spec for every row and only catalog codes', () => {
    expect(Object.keys(UPSTREAM_ERROR_TABLE)).toEqual([...UPSTREAM_ROWS]);
    for (const spec of Object.values(UPSTREAM_ERROR_TABLE)) {
      expect(spec.read === null || spec.read.code in ERROR_CATALOG).toBe(true);
    }
  });
});

describe('retry and breaker signals', () => {
  const inline = (outcome: UpstreamOutcome, kind: RequestKind = 'READ'): boolean => {
    const mapping = mapUpstream(outcome, { kind, as: 'USER' });
    return !mapping.ok && mapping.inlineRetry;
  };

  it('retries interactive reads inline only on 429/502/503/504 and network errors (S15-DR-021)', () => {
    const retried = [
      http(429),
      http(502),
      http(503),
      http(504),
      { kind: 'NOT_SENT', cause: 'CONNECT_ERROR' },
      { kind: 'NO_RESPONSE', cause: 'TIMEOUT' },
      { kind: 'NO_RESPONSE', cause: 'RESET' },
    ] as const satisfies readonly UpstreamOutcome[];
    const notRetried = [
      http(500),
      http(400),
      http(401),
      http(404),
      { kind: 'SUCCESS', status: 200, bodyValid: false },
      { kind: 'TOO_LARGE', status: 200 },
      { kind: 'NOT_SENT', cause: 'BREAKER_OPEN' },
      { kind: 'NOT_SENT', cause: 'DEADLINE' },
      { kind: 'NOT_SENT', cause: 'LOCAL_RATE_LIMIT' },
    ] as const satisfies readonly UpstreamOutcome[];
    expect(retried.map((o) => inline(o))).toEqual(retried.map(() => true));
    expect(notRetried.map((o) => inline(o))).toEqual(notRetried.map(() => false));
    expect(retried.map((o) => inline(o, 'WRITE'))).toEqual(retried.map(() => false));
  });

  it('counts only 5xx, timeouts and network errors against the breaker', () => {
    const breakerOf = (outcome: UpstreamOutcome) =>
      mapUpstream(outcome, { kind: 'READ', as: 'APP' }).breaker;
    expect(
      [
        http(500),
        http(503),
        { kind: 'NO_RESPONSE', cause: 'TIMEOUT' } as const,
        { kind: 'NOT_SENT', cause: 'CONNECT_ERROR' } as const,
      ].map(breakerOf),
    ).toEqual(['FAILURE', 'FAILURE', 'FAILURE', 'FAILURE']);
    expect(
      [
        http(404),
        http(429),
        { kind: 'SUCCESS', status: 200, bodyValid: false } as const,
        { kind: 'NOT_SENT', cause: 'BREAKER_OPEN' } as const,
      ].map(breakerOf),
    ).toEqual(['SUCCESS', 'SUCCESS', 'SUCCESS', 'NEUTRAL']);
  });
});

describe('upstreamError', () => {
  const failure = (outcome: UpstreamOutcome, kind: RequestKind = 'READ') => {
    const mapping = mapUpstream(outcome, { kind, as: 'APP' });
    if (mapping.ok) throw new Error('expected a failure');
    return mapping;
  };

  it('carries Retry-After for RATE_LIMITED, at least one second', () => {
    expect(upstreamError(failure(http(429, 30_000))).retryAfterSeconds).toBe(30);
    expect(upstreamError(failure(http(429, 1_200))).retryAfterSeconds).toBe(2);
    expect(upstreamError(failure(http(429))).retryAfterSeconds).toBe(1);
    expect(upstreamError(failure(http(503, 4_000))).retryAfterSeconds).toBeUndefined();
  });

  it('records the row, write outcome, health and status as structured detail', () => {
    const error = upstreamError(failure(http(403), 'WRITE'), { upstreamRequestId: 'req-1' });
    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({
      code: 'SOURCE_ACCESS_DENIED',
      messageKey: 'pos.error.sourceAccessDenied',
      message: MESSAGES_EN['pos.error.sourceAccessDenied'],
      retryable: false,
      detail: {
        row: 'HTTP_403',
        writeOutcome: 'FAILED_PERMANENT',
        health: 'PERMISSION_GAP',
        httpStatus: 403,
        upstreamRequestId: 'req-1',
      },
    });
  });
});
