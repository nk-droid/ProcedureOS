import { FIT_TEST, FitSigner, FixedClock } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JwksCache } from './jwks-cache.js';
import { createFitVerifier } from './verify-fit.js';
import type { FitVerifierOptions } from './verify-fit.js';
import { FitVerificationError } from './types.js';
import type { FitFailureReason, FitVerifier } from './types.js';

const clock = new FixedClock('2026-12-11T09:00:00.000Z');
let signer: FitSigner;
let verifier: FitVerifier;

function makeVerifier(
  overrides: Partial<FitVerifierOptions> & { jwksUrl?: URL } = {},
): FitVerifier {
  const { jwksUrl, ...rest } = overrides;
  return createFitVerifier({
    keys: new JwksCache({
      url: jwksUrl ?? signer.jwksUrl,
      clock,
      allowInsecureHttp: true,
      timeoutMs: 500,
    }),
    clock,
    issuer: FIT_TEST.issuer,
    appId: FIT_TEST.appId,
    algorithms: ['RS256'],
    allowedEnvironmentIds: [FIT_TEST.environmentId],
    environmentType: 'development',
    clockSkewSeconds: 60,
    maxLifetimeSeconds: 3_600,
    ...rest,
  });
}

beforeAll(async () => {
  signer = await FitSigner.start({ clock });
  verifier = makeVerifier();
});

afterAll(async () => {
  await signer.stop();
});

async function reasonFor(
  header: string | undefined,
  v: FitVerifier = verifier,
): Promise<FitFailureReason> {
  try {
    await v.verify(header);
  } catch (error) {
    if (error instanceof FitVerificationError) return error.reason;
    throw error;
  }
  throw new Error('expected verification to fail');
}

const bearer = (t: string): string => `Bearer ${t}`;
const now = (): number => signer.nowSeconds();

describe('FitVerifier: accepted tokens', () => {
  it('derives the context from a valid user FIT', async () => {
    const ctx = await verifier.verify(bearer(await signer.sign()));
    expect(ctx).toMatchObject({
      appId: FIT_TEST.appId,
      cloudId: FIT_TEST.cloudId,
      installationId: FIT_TEST.installationId,
      environment: { type: 'development', id: FIT_TEST.environmentId },
      principal: { kind: 'USER', accountId: FIT_TEST.accountId },
      moduleKey: FIT_TEST.moduleKey,
      moduleType: FIT_TEST.moduleType,
      issuedAt: '2026-12-11T09:00:00.000Z',
    });
  });

  it('treats a FIT without principal as an APP invocation', async () => {
    const ctx = await verifier.verify(bearer(await signer.sign({ principal: null })));
    expect(ctx.principal).toEqual({ kind: 'APP' });
  });

  it('accepts clock skew of exactly 60 s and rejects 61 s', async () => {
    const t = now();
    await expect(
      verifier.verify(bearer(await signer.sign({ iat: t - 400, exp: t - 60 }))),
    ).resolves.toBeDefined();
    expect(await reasonFor(bearer(await signer.sign({ iat: t - 400, exp: t - 61 })))).toBe(
      'FIT_EXPIRED',
    );
    await expect(
      verifier.verify(bearer(await signer.sign({ nbf: t + 60 }))),
    ).resolves.toBeDefined();
    expect(await reasonFor(bearer(await signer.sign({ nbf: t + 61 })))).toBe('FIT_NOT_YET_VALID');
    await expect(
      verifier.verify(bearer(await signer.sign({ iat: t + 60, exp: t + 300 }))),
    ).resolves.toBeDefined();
    expect(await reasonFor(bearer(await signer.sign({ iat: t + 61, exp: t + 300 })))).toBe(
      'FIT_NOT_YET_VALID',
    );
  });

  it('accepts an audience array that contains the app', async () => {
    const token = await signer.sign({ aud: ['another-audience', FIT_TEST.appId] });
    await expect(verifier.verify(bearer(token))).resolves.toBeDefined();
  });

  it('uses a configured audience distinct from the app ID', async () => {
    const v = makeVerifier({ audience: 'custom-audience' });
    await expect(
      v.verify(bearer(await signer.sign({ aud: 'custom-audience' }))),
    ).resolves.toBeDefined();
    expect(await reasonFor(bearer(await signer.sign()), v)).toBe('FIT_AUDIENCE_MISMATCH');
  });

  it('accepts a lifetime equal to the maximum', async () => {
    const t = now();
    const token = await signer.sign({ iat: t, exp: t + 3_600 });
    await expect(verifier.verify(bearer(token))).resolves.toMatchObject({ appId: FIT_TEST.appId });
  });
});

describe('FitVerifier: rejected tokens (S01-AC-018, S02-AC-002)', () => {
  it('rejects a missing or empty header', async () => {
    expect(await reasonFor(undefined)).toBe('FIT_MISSING');
    expect(await reasonFor('   ')).toBe('FIT_MISSING');
  });

  it('rejects non-bearer and garbage tokens', async () => {
    expect(await reasonFor('Basic dXNlcjpwYXNz')).toBe('FIT_MALFORMED');
    expect(await reasonFor('Bearer not-a-jwt')).toBe('FIT_MALFORMED');
    expect(await reasonFor('Bearer aaa.bbb.ccc')).toBe('FIT_MALFORMED');
  });

  it('rejects a tampered payload', async () => {
    expect(await reasonFor(bearer(await signer.tampered()))).toBe('FIT_SIGNATURE_INVALID');
  });

  it('rejects a token signed by an unknown key', async () => {
    expect(await reasonFor(bearer(await signer.sign({}, { otherKey: true })))).toBe(
      'FIT_SIGNATURE_INVALID',
    );
    expect(
      await reasonFor(bearer(await signer.sign({}, { otherKey: true, kid: 'unknown-kid' }))),
    ).toBe('FIT_SIGNATURE_INVALID');
  });

  it('rejects alg none and HS256 algorithm confusion', async () => {
    expect(await reasonFor(bearer(signer.unsecured()))).toBe('FIT_ALG_NOT_ALLOWED');
    expect(await reasonFor(bearer(await signer.hs256()))).toBe('FIT_ALG_NOT_ALLOWED');
  });

  it('rejects an allowed algorithm that the configuration does not list', async () => {
    const v = makeVerifier({ algorithms: ['ES256'] });
    expect(await reasonFor(bearer(await signer.sign()), v)).toBe('FIT_ALG_NOT_ALLOWED');
  });

  it('rejects a token without a kid header', async () => {
    expect(await reasonFor(bearer(await signer.sign({}, { kid: null })))).toBe('FIT_KID_MISSING');
  });

  it('rejects wrong issuer and audience', async () => {
    expect(await reasonFor(bearer(await signer.sign({ iss: 'someone-else' })))).toBe(
      'FIT_ISSUER_MISMATCH',
    );
    expect(await reasonFor(bearer(await signer.sign({ aud: FIT_TEST.otherAppId })))).toBe(
      'FIT_AUDIENCE_MISMATCH',
    );
  });

  it('rejects a valid FIT from another Forge environment (S02-AC-004)', async () => {
    const token = await signer.sign({
      app: { environment: { type: 'STAGING', id: FIT_TEST.otherEnvironmentId } },
    });
    expect(await reasonFor(bearer(token))).toBe('FIT_ENVIRONMENT_NOT_ALLOWED');
    await expect(verifier.verify(bearer(token))).rejects.toMatchObject({
      detail: { environmentId: FIT_TEST.otherEnvironmentId },
    });
  });

  it('rejects an allowed environment ID with the wrong environment type', async () => {
    const token = await signer.sign({
      app: { environment: { type: 'PRODUCTION', id: FIT_TEST.environmentId } },
    });
    expect(await reasonFor(bearer(token))).toBe('FIT_ENVIRONMENT_NOT_ALLOWED');
  });

  it('carries no claim detail when an earlier check fails', async () => {
    const token = await signer.sign({
      iss: 'someone-else',
      app: { environment: { type: 'STAGING', id: FIT_TEST.otherEnvironmentId } },
    });
    await expect(verifier.verify(bearer(token))).rejects.toMatchObject({
      reason: 'FIT_ISSUER_MISMATCH',
      detail: {},
    });
  });

  it('rejects missing required claims', async () => {
    expect(await reasonFor(bearer(await signer.sign({ exp: null })))).toBe('FIT_MISSING_CLAIM');
    expect(await reasonFor(bearer(await signer.sign({ app: { installationId: undefined } })))).toBe(
      'FIT_MISSING_CLAIM',
    );
    expect(await reasonFor(bearer(await signer.sign({ context: { cloudId: '' } })))).toBe(
      'FIT_MISSING_CLAIM',
    );
    expect(
      await reasonFor(
        bearer(
          await signer.sign({
            app: { environment: { type: 'WEIRD', id: FIT_TEST.environmentId } },
          }),
        ),
      ),
    ).toBe('FIT_MISSING_CLAIM');
  });

  it('rejects an app.id claim that differs from the bound app', async () => {
    const token = await signer.sign({ app: { id: FIT_TEST.otherAppId } });
    expect(await reasonFor(bearer(token))).toBe('FIT_APP_MISMATCH');
  });

  it('rejects a token whose lifetime exceeds the maximum', async () => {
    const t = now();
    expect(await reasonFor(bearer(await signer.sign({ iat: t, exp: t + 3_601 })))).toBe(
      'FIT_LIFETIME_EXCEEDED',
    );
  });

  it('maps every negative variant to a non-dependency failure', async () => {
    for (const variant of await signer.negativeVariants()) {
      const reason = await reasonFor(variant.header);
      expect({ variant: variant.name, dependency: reason === 'FIT_JWKS_UNAVAILABLE' }).toEqual({
        variant: variant.name,
        dependency: false,
      });
    }
  });
});

describe('FitVerifier: key availability', () => {
  it('never accepts when the JWKS is unreachable', async () => {
    const cold = makeVerifier({ jwksUrl: new URL('http://127.0.0.1:9/.well-known/jwks.json') });
    expect(await reasonFor(bearer(await signer.sign()), cold)).toBe('FIT_JWKS_UNAVAILABLE');
  });

  it('never accepts when the JWKS endpoint returns an error', async () => {
    const fresh = makeVerifier();
    signer.setJwksAvailable(false);
    try {
      expect(await reasonFor(bearer(await signer.sign()), fresh)).toBe('FIT_JWKS_UNAVAILABLE');
    } finally {
      signer.setJwksAvailable(true);
    }
  });

  it('never accepts when the key set has a duplicate kid', async () => {
    const fresh = makeVerifier();
    signer.setJwksMode('duplicate-kid');
    try {
      expect(await reasonFor(bearer(await signer.sign()), fresh)).toBe('FIT_JWKS_UNAVAILABLE');
    } finally {
      signer.setJwksMode('ok');
    }
  });
});
