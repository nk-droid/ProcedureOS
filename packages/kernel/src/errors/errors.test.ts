import { describe, expect, it } from 'vitest';
import { KernelInvariantError } from './invariant.js';
import { KernelError } from './kernel-error.js';

describe('KernelError', () => {
  it('takes retryability and message key from the catalog', () => {
    const error = new KernelError('DEPENDENCY_UNAVAILABLE', 'app pool exhausted');
    expect(error).toMatchObject({
      name: 'KernelError',
      code: 'DEPENDENCY_UNAVAILABLE',
      messageKey: 'pos.error.dependencyUnavailable',
      retryable: true,
      message: 'app pool exhausted',
    });
    expect(error.retryAfterSeconds).toBeUndefined();
  });

  it('accepts a message key override and a cause', () => {
    const cause = new Error('40001');
    const error = new KernelError('DEPENDENCY_UNAVAILABLE', 'serialization retries exhausted', {
      messageKey: 'pos.error.contention',
      retryAfterSeconds: 1,
      cause,
    });
    expect(error.messageKey).toBe('pos.error.contention');
    expect(error.retryAfterSeconds).toBe(1);
    expect(error.cause).toBe(cause);
  });
});

describe('KernelInvariantError', () => {
  it('carries a stable invariant label', () => {
    const error = new KernelInvariantError('tx.bind_tenant_twice', 'bindTenant called twice');
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: 'KernelInvariantError',
      invariant: 'tx.bind_tenant_twice',
    });
  });
});
