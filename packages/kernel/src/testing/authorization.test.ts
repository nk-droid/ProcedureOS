import { describe, expect, it, vi } from 'vitest';
import { FakeAuthorizationService } from './authorization.js';
import { trustedContext } from './context.js';

const procedure = { kind: 'PROCEDURE', id: 'prc_1' } as const;
const other = { kind: 'PROCEDURE', id: 'prc_2' } as const;

describe('FakeAuthorizationService', () => {
  it('denies unscripted checks and allows scripted ones, most specific first', async () => {
    const authz = new FakeAuthorizationService()
      .allow('procedure.author')
      .deny(
        'procedure.author',
        { code: 'SOD_VIOLATION', reasons: ['SOD_AUTHOR_SELF_PUBLISH'] },
        other,
      );
    const ctx = trustedContext();

    expect(await authz.authorize(ctx, 'procedure.publish', procedure)).toEqual({
      allowed: false,
      code: 'FORBIDDEN',
      reasons: ['NO_GRANT'],
      policyVersionId: FakeAuthorizationService.POLICY_VERSION_ID,
      evaluatedPrincipal: 'user:account-0001',
    });
    expect((await authz.authorize(ctx, 'procedure.author', procedure)).allowed).toBe(true);
    expect(await authz.authorize(ctx, 'procedure.author', other)).toMatchObject({
      allowed: false,
      code: 'SOD_VIOLATION',
    });
    expect(authz.calls.map((c) => [c.action, c.resource.id])).toEqual([
      ['procedure.publish', 'prc_1'],
      ['procedure.author', 'prc_1'],
      ['procedure.author', 'prc_2'],
    ]);
  });

  it('fails and delays on request', async () => {
    vi.useFakeTimers();
    try {
      const authz = new FakeAuthorizationService().allow('procedure.author').delay(5_000);
      let settled = false;
      const decision = authz.authorize(trustedContext(), 'procedure.author', procedure);
      void decision.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await decision).allowed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    const failing = new FakeAuthorizationService().fail(new Error('policy store down'));
    await expect(
      failing.authorize(trustedContext(), 'procedure.author', procedure),
    ).rejects.toThrow('policy store down');
    await expect(failing.getMyCapabilities()).rejects.toThrow('not scripted');
  });
});
