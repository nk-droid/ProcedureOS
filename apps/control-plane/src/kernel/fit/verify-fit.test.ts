import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FitSigner,
  OTHER_ENV_ID,
  TEST_ACCOUNT_ID,
  TEST_APP_ID,
  TEST_ENV_ID,
  TEST_ISSUER,
} from '../../../test/support/fit-signer.js';
import { createFitVerifier } from './verify-fit.js';
import { FitVerificationError } from './types.js';
import type { FitFailureReason, FitVerifier } from './types.js';

let signer: FitSigner;
let verifier: FitVerifier;

beforeAll(async () => {
  signer = await FitSigner.start();
  verifier = createFitVerifier({
    jwks: signer.jwksUrl,
    issuer: TEST_ISSUER,
    appId: TEST_APP_ID,
    algorithms: ['RS256'],
    allowedEnvironmentIds: [TEST_ENV_ID],
    clockToleranceSeconds: 60,
    maxLifetimeSeconds: 3_600,
    jwksTimeoutMs: 1_000,
  });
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

describe('FitVerifier — accepted tokens', () => {
  it('derives the context from a valid user FIT', async () => {
    const ctx = await verifier.verify(bearer(await signer.sign()));
    expect(ctx).toMatchObject({
      appId: TEST_APP_ID,
      cloudId: 'cloud-0001',
      environment: { type: 'development', id: TEST_ENV_ID },
      principal: { kind: 'USER', accountId: TEST_ACCOUNT_ID },
      moduleKey: 'pos-workspace',
      moduleType: 'jira:globalPage',
    });
    expect(ctx.installationId).toMatch(/^ari:cloud:ecosystem::installation\//);
  });

  it('treats a FIT without principal as an APP invocation', async () => {
    const ctx = await verifier.verify(bearer(await signer.sign({ principal: null })));
    expect(ctx.principal).toEqual({ kind: 'APP' });
  });

  it('accepts expiry within the 60 s clock tolerance', async () => {
    const now = FitSigner.nowSeconds();
    await expect(
      verifier.verify(bearer(await signer.sign({ iat: now - 400, exp: now - 30 }))),
    ).resolves.toBeDefined();
  });
});

describe('FitVerifier — rejected tokens (S01-AC-018)', () => {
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

  it('rejects alg none', async () => {
    expect(await reasonFor(bearer(signer.unsecured()))).toBe('FIT_ALG_NOT_ALLOWED');
  });

  it('rejects HS256 algorithm confusion', async () => {
    expect(await reasonFor(bearer(await signer.hs256()))).toBe('FIT_ALG_NOT_ALLOWED');
  });

  it('rejects expired tokens beyond tolerance (clock skew > 60 s)', async () => {
    const now = FitSigner.nowSeconds();
    expect(await reasonFor(bearer(await signer.sign({ iat: now - 600, exp: now - 61 })))).toBe(
      'FIT_EXPIRED',
    );
  });

  it('rejects tokens not yet valid beyond tolerance', async () => {
    const now = FitSigner.nowSeconds();
    expect(await reasonFor(bearer(await signer.sign({ nbf: now + 120 })))).toBe(
      'FIT_NOT_YET_VALID',
    );
  });

  it('rejects wrong issuer and audience', async () => {
    expect(await reasonFor(bearer(await signer.sign({ iss: 'someone-else' })))).toBe(
      'FIT_ISSUER_MISMATCH',
    );
    expect(
      await reasonFor(
        bearer(
          await signer.sign({
            aud: 'ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999',
          }),
        ),
      ),
    ).toBe('FIT_AUDIENCE_MISMATCH');
  });

  it('rejects a valid FIT from another Forge environment', async () => {
    const token = await signer.sign({
      app: { environment: { type: 'STAGING', id: OTHER_ENV_ID } },
    });
    expect(await reasonFor(bearer(token))).toBe('FIT_ENVIRONMENT_NOT_ALLOWED');
    await expect(verifier.verify(bearer(token))).rejects.toMatchObject({
      detail: { environmentId: OTHER_ENV_ID },
    });
  });

  it('carries no claim detail when an earlier check fails', async () => {
    const token = await signer.sign({
      iss: 'someone-else',
      app: { environment: { type: 'STAGING', id: OTHER_ENV_ID } },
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
        bearer(await signer.sign({ app: { environment: { type: 'WEIRD', id: TEST_ENV_ID } } })),
      ),
    ).toBe('FIT_MISSING_CLAIM');
  });

  it('rejects an app.id claim that differs from the bound app', async () => {
    const token = await signer.sign({
      app: { id: 'ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999' },
    });
    expect(await reasonFor(bearer(token))).toBe('FIT_APP_MISMATCH');
  });

  it('rejects a token without a kid header', async () => {
    expect(await reasonFor(bearer(await signer.sign({}, { kid: null })))).toBe('FIT_KID_MISSING');
  });

  it('rejects a token whose lifetime exceeds the maximum', async () => {
    const now = Math.floor(Date.now() / 1000);
    const long = await signer.sign({ iat: now, exp: now + 3_601 });
    expect(await reasonFor(bearer(long))).toBe('FIT_LIFETIME_EXCEEDED');
    const ok = await signer.sign({ iat: now, exp: now + 3_600 });
    await expect(verifier.verify(bearer(ok))).resolves.toMatchObject({ appId: TEST_APP_ID });
  });

  it('never accepts when the JWKS is unavailable', async () => {
    const cold = createFitVerifier({
      jwks: new URL('http://127.0.0.1:9/.well-known/jwks.json'),
      issuer: TEST_ISSUER,
      appId: TEST_APP_ID,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [TEST_ENV_ID],
      clockToleranceSeconds: 60,
      maxLifetimeSeconds: 3_600,
      jwksTimeoutMs: 500,
    });
    expect(await reasonFor(bearer(await signer.sign()), cold)).toBe('FIT_JWKS_UNAVAILABLE');
  });

  it('never accepts when the JWKS endpoint returns an error', async () => {
    const fresh = createFitVerifier({
      jwks: signer.jwksUrl,
      issuer: TEST_ISSUER,
      appId: TEST_APP_ID,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [TEST_ENV_ID],
      clockToleranceSeconds: 60,
      maxLifetimeSeconds: 3_600,
      jwksTimeoutMs: 500,
    });
    signer.setJwksAvailable(false);
    try {
      expect(await reasonFor(bearer(await signer.sign()), fresh)).toBe('FIT_JWKS_UNAVAILABLE');
    } finally {
      signer.setJwksAvailable(true);
    }
  });
});
