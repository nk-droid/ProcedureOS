import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { guardVersionWrite, isVersionImmutable } from './version-errors.js';

describe('guardVersionWrite', () => {
  it('maps P0901 to VERSION_IMMUTABLE and passes everything else through', async () => {
    const immutable = Object.assign(new Error('VERSION_IMMUTABLE'), { code: 'P0901' });
    const rejection: unknown = await guardVersionWrite(() => Promise.reject(immutable)).catch(
      (e: unknown) => e,
    );
    expect(rejection).toBeInstanceOf(DomainRejection);
    expect((rejection as DomainRejection).code).toBe('VERSION_IMMUTABLE');

    const other = Object.assign(new Error('x'), { code: '23505' });
    await expect(guardVersionWrite(() => Promise.reject(other))).rejects.toBe(other);
    await expect(guardVersionWrite(() => Promise.resolve(7))).resolves.toBe(7);
    expect([isVersionImmutable(immutable), isVersionImmutable(null)]).toEqual([true, false]);
  });
});
