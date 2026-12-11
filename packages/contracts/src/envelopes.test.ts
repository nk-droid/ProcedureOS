import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CommandEnvelope,
  Err,
  QueryEnvelope,
  commandEnvelope,
  okEnvelope,
  queryEnvelope,
} from './envelopes.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const COR = `cor_${ULID}`;

const command = {
  command: 'setFeatureFlag',
  schemaVersion: '1',
  commandId: ULID,
  idempotencyKey: 'ui:flag-toggle-1',
  expected: [{ aggregate: 'feature_flag', id: `ffl_${ULID}`, revision: 3 }],
  payload: { key: 'designer.v2', enabled: true },
};

function issues(schema: z.ZodType, value: unknown): { path: string; code: string }[] {
  const result = schema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code }));
}

describe('CommandEnvelope', () => {
  it('accepts a valid envelope', () => {
    expect(issues(CommandEnvelope, command)).toEqual([]);
  });

  it('rejects unknown top-level keys', () => {
    expect(issues(CommandEnvelope, { ...command, tenantId: 'tnt_x' })).toEqual([
      { path: '', code: 'unrecognized_keys' },
    ]);
  });

  it.each([['2'], [1], [undefined]])('rejects schemaVersion %j', (schemaVersion) => {
    expect(issues(CommandEnvelope, { ...command, schemaVersion })[0]?.path).toBe('schemaVersion');
  });

  it.each([ULID.toLowerCase(), ULID.slice(1), `run_${ULID}`])(
    'rejects commandId %s',
    (commandId) => {
      expect(issues(CommandEnvelope, { ...command, commandId })[0]?.path).toBe('commandId');
    },
  );

  it.each(['short', 'has space-123', 'x'.repeat(129), ''])('rejects idempotencyKey %j', (key) => {
    expect(issues(CommandEnvelope, { ...command, idempotencyKey: key })[0]?.path).toBe(
      'idempotencyKey',
    );
  });

  it.each([
    ['revision 0', { aggregate: 'feature_flag', id: `ffl_${ULID}`, revision: 0 }],
    ['fractional revision', { aggregate: 'feature_flag', id: `ffl_${ULID}`, revision: 1.5 }],
    ['unprefixed id', { aggregate: 'feature_flag', id: ULID, revision: 1 }],
    ['unknown prefix', { aggregate: 'feature_flag', id: `zzz_${ULID}`, revision: 1 }],
    ['camelCase aggregate', { aggregate: 'featureFlag', id: `ffl_${ULID}`, revision: 1 }],
    ['extra key', { aggregate: 'feature_flag', id: `ffl_${ULID}`, revision: 1, tenantId: 'x' }],
  ])('rejects an expected entry with %s', (_label, entry) => {
    expect(issues(CommandEnvelope, { ...command, expected: [entry] })[0]?.path).toMatch(
      /^expected\.0/,
    );
  });

  it('caps expected at 16 entries without duplicates', () => {
    const entry = (n: number) => ({
      aggregate: 'feature_flag',
      id: `ffl_${ULID.slice(0, -2)}${String(n).padStart(2, '0')}`,
      revision: 1,
    });
    const sixteen = Array.from({ length: 16 }, (_, n) => entry(n));
    expect(issues(CommandEnvelope, { ...command, expected: sixteen })).toEqual([]);
    expect(issues(CommandEnvelope, { ...command, expected: [...sixteen, entry(16)] })).toEqual([
      { path: 'expected', code: 'too_big' },
    ]);
    expect(issues(CommandEnvelope, { ...command, expected: [entry(1), entry(1)] })).toEqual([
      { path: 'expected', code: 'custom' },
    ]);
  });

  it('requires an object payload', () => {
    expect(issues(CommandEnvelope, { ...command, payload: undefined })[0]?.path).toBe('payload');
    expect(issues(CommandEnvelope, { ...command, payload: [] })[0]?.path).toBe('payload');
  });

  it('narrows the payload with a strict command schema and stays strict at the top', () => {
    const schema = commandEnvelope(z.strictObject({ key: z.string(), enabled: z.boolean() }));
    expect(issues(schema, command)).toEqual([]);
    expect(issues(schema, { ...command, payload: { ...command.payload, extra: 1 } })).toEqual([
      { path: 'payload', code: 'unrecognized_keys' },
    ]);
    expect(issues(schema, { ...command, extra: 1 })).toEqual([
      { path: '', code: 'unrecognized_keys' },
    ]);
  });
});

describe('QueryEnvelope', () => {
  const query = { query: 'getSystemStatus', schemaVersion: '1', params: {} };

  it('accepts a valid envelope with paging', () => {
    expect(issues(QueryEnvelope, { ...query, page: { cursor: 'abc', limit: 200 } })).toEqual([]);
  });

  it.each([0, 201, 2.5])('rejects page.limit %d', (limit) => {
    expect(issues(QueryEnvelope, { ...query, page: { limit } })[0]?.path).toBe('page.limit');
  });

  it('rejects unknown keys at the top and in page', () => {
    expect(issues(QueryEnvelope, { ...query, debug: true })[0]?.code).toBe('unrecognized_keys');
    expect(issues(QueryEnvelope, { ...query, page: { offset: 10 } })[0]?.path).toBe('page');
  });

  it('rejects schemaVersion other than "1"', () => {
    expect(issues(QueryEnvelope, { ...query, schemaVersion: '2' })[0]?.path).toBe('schemaVersion');
  });

  it('narrows params with the query schema', () => {
    const schema = queryEnvelope(z.strictObject({ runId: z.string() }));
    expect(issues(schema, { ...query, params: { runId: 'x' } })).toEqual([]);
    expect(issues(schema, query)[0]?.path).toBe('params.runId');
  });
});

describe('response envelopes', () => {
  const err = {
    ok: false,
    error: {
      code: 'VALIDATION_FAILED',
      message: 'The request is invalid.',
      messageKey: 'pos.error.validationFailed',
      fieldErrors: [{ path: 'payload.key', code: 'CUSTOM:FLAG_LOCKED', message: 'Locked.' }],
      retryable: false,
      correlationId: COR,
      remediation: {
        kind: 'CONTACT_ROLE',
        messageKey: 'pos.remediation.contactRole',
        roleKey: 'tenant.admin',
      },
    },
  };

  it('accepts a valid error envelope', () => {
    expect(issues(Err, err)).toEqual([]);
  });

  it.each([
    ['unknown code', { code: 'TEAPOT' }, 'error.code'],
    ['non-pos message key', { messageKey: 'errors.X' }, 'error.messageKey'],
    ['bare correlation id', { correlationId: ULID }, 'error.correlationId'],
    [
      'unknown field error code',
      { fieldErrors: [{ path: 'a', code: 'NOPE', message: 'x' }] },
      'error.fieldErrors.0.code',
    ],
    ['negative retryAfterSeconds', { retryAfterSeconds: -1 }, 'error.retryAfterSeconds'],
    ['unknown key', { stack: 'at …' }, 'error'],
  ])('rejects %s', (_label, patch, path) => {
    expect(issues(Err, { ...err, error: { ...err.error, ...patch } })[0]?.path).toBe(path);
  });

  it.each(['tenant.admin', 'finance-approvers', 'APPROVER'])(
    'accepts remediation role key %s',
    (roleKey) => {
      const remediation = { ...err.error.remediation, roleKey };
      expect(issues(Err, { ...err, error: { ...err.error, remediation } })).toEqual([]);
    },
  );

  it.each(['Approver', 'NOT_A_TEMPLATE', ''])('rejects remediation role key %j', (roleKey) => {
    const remediation = { ...err.error.remediation, roleKey };
    expect(issues(Err, { ...err, error: { ...err.error, remediation } })[0]?.path).toBe(
      'error.remediation.roleKey',
    );
  });

  it('accepts the empty path for errors about the whole body', () => {
    const fieldErrors = [
      { path: '', code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large.' },
    ];
    expect(issues(Err, { ...err, error: { ...err.error, fieldErrors } })).toEqual([]);
  });

  it('caps fieldErrors at 50', () => {
    const fieldErrors = Array.from({ length: 51 }, () => err.error.fieldErrors[0]);
    expect(issues(Err, { ...err, error: { ...err.error, fieldErrors } })[0]).toEqual({
      path: 'error.fieldErrors',
      code: 'too_big',
    });
  });

  it('validates success envelopes against the result schema', () => {
    const schema = okEnvelope(z.strictObject({ enabled: z.boolean() }));
    expect(issues(schema, { ok: true, result: { enabled: true }, correlationId: COR })).toEqual([]);
    expect(issues(schema, { ok: true, result: {}, correlationId: COR })[0]?.path).toBe(
      'result.enabled',
    );
  });
});
