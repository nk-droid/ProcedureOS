import { describe, expect, it } from 'vitest';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import { mapPgError, toKernelError } from './pg-errors.js';

/** T02-010: PostgreSQL error mapping (S02-DR-032). */
const pgError = (code: string, message = 'boom', constraint?: string) =>
  Object.assign(new Error(message), { code, ...(constraint === undefined ? {} : { constraint }) });

describe('mapPgError', () => {
  it.each([
    ['40001', 'serialization failure'],
    ['40P01', 'deadlock'],
    ['57014', 'statement timeout'],
    ['55P03', 'lock timeout'],
    ['25P03', 'idle-in-transaction timeout'],
    ['57P01', 'admin shutdown'],
    ['08006', 'connection failure'],
    ['08001', 'cannot establish connection'],
    ['53300', 'too many connections'],
  ])('maps %s (%s) to DEPENDENCY_UNAVAILABLE', (code) => {
    expect(mapPgError(pgError(code))).toEqual({
      code: 'DEPENDENCY_UNAVAILABLE',
      sqlstate: code,
      invariant: undefined,
      security: false,
    });
  });

  it('maps dropped connections without a SQLSTATE to DEPENDENCY_UNAVAILABLE', () => {
    expect(mapPgError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })).code).toBe(
      'DEPENDENCY_UNAVAILABLE',
    );
    expect(mapPgError(new Error('Connection terminated unexpectedly')).code).toBe(
      'DEPENDENCY_UNAVAILABLE',
    );
  });

  it('keeps unique violations a defect unless the handler maps the constraint', () => {
    const error = pgError('23505', 'duplicate key', 'procedures_key_uq');
    expect(mapPgError(error)).toMatchObject({ code: 'INTERNAL_ERROR', invariant: undefined });
    const options = {
      uniqueViolation: (constraint: string | undefined) =>
        constraint === 'procedures_key_uq' ? ('PRECONDITION_FAILED' as const) : undefined,
    };
    expect(mapPgError(error, options).code).toBe('PRECONDITION_FAILED');
    expect(mapPgError(pgError('23505', 'duplicate key', 'other_uq'), options).code).toBe(
      'INTERNAL_ERROR',
    );
  });

  it.each([
    ['42501', 'permission denied for table x', 'pg.insufficient_privilege'],
    ['42501', 'new row violates row-level security policy for table "x"', 'pg.rls_violation'],
    ['25006', 'cannot execute INSERT in a read-only transaction', 'pg.read_only_write'],
    ['P0001', 'POS_IMMUTABLE_ROW', 'pg.immutable_row'],
    ['P0001', 'POS_IMMUTABLE_COLUMN', 'pg.immutable_column'],
  ])('maps %s "%s" to INTERNAL_ERROR with a security invariant', (code, message, invariant) => {
    expect(mapPgError(pgError(code, message))).toEqual({
      code: 'INTERNAL_ERROR',
      sqlstate: code,
      invariant,
      security: true,
    });
  });

  it('maps an incomplete idempotency record to a non-security invariant', () => {
    expect(mapPgError(pgError('P0001', 'POS_IDEMPOTENCY_INCOMPLETE'))).toEqual({
      code: 'INTERNAL_ERROR',
      sqlstate: 'P0001',
      invariant: 'pg.idempotency_incomplete',
      security: false,
    });
  });

  it('maps other errors to INTERNAL_ERROR without an invariant', () => {
    expect(mapPgError(pgError('P0001', 'custom raise'))).toMatchObject({
      code: 'INTERNAL_ERROR',
      invariant: undefined,
      security: false,
    });
    expect(mapPgError(pgError('42P01', 'relation does not exist')).code).toBe('INTERNAL_ERROR');
    expect(mapPgError('not an error').code).toBe('INTERNAL_ERROR');
    expect(mapPgError(null).code).toBe('INTERNAL_ERROR');
  });

  it('passes kernel errors through and counts kernel invariants', () => {
    expect(mapPgError(new KernelError('DEPENDENCY_UNAVAILABLE', 'pool')).code).toBe(
      'DEPENDENCY_UNAVAILABLE',
    );
    expect(mapPgError(new KernelInvariantError('repo.update_unlocked', 'x'))).toMatchObject({
      code: 'INTERNAL_ERROR',
      invariant: 'repo.update_unlocked',
      security: false,
    });
  });
});

describe('toKernelError', () => {
  it('wraps the original error as the cause', () => {
    const cause = pgError('55P03', 'lock timeout');
    const error = toKernelError(cause);
    expect(error).toBeInstanceOf(KernelError);
    expect(error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(error.retryable).toBe(true);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('database error (55P03)');
  });

  it('returns kernel errors unchanged', () => {
    const original = new KernelError('NOT_FOUND', 'gone');
    expect(toKernelError(original)).toBe(original);
  });
});
