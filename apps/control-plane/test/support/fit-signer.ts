import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { JWK, CryptoKey } from 'jose';

/**
 * Test-only FIT signer: local RSA key pair + JWKS HTTP server on an ephemeral port.
 * Claim layout mirrors the assumed Forge FIT shape in src/kernel/fit/claim-paths.ts
 * [VERIFY: SPK-01 Q04]. S02 moves this into @procedureos/kernel/testing.
 */
export const TEST_APP_ID = 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000001';
export const TEST_ENV_ID = 'env-dev-0001';
export const OTHER_ENV_ID = 'env-stg-0002';
export const TEST_ISSUER = 'forge/invocation-token';
export const TEST_ACCOUNT_ID = '712020:canary-account-id-0000';

export type ClaimOverrides = {
  principal?: string | null;
  app?: Record<string, unknown>;
  context?: Record<string, unknown>;
  iss?: string;
  aud?: string;
  iat?: number;
  exp?: number | null;
  nbf?: number;
};

export class FitSigner {
  private constructor(
    private readonly privateKey: CryptoKey,
    private readonly otherPrivateKey: CryptoKey,
    readonly publicJwk: JWK,
    readonly jwksUrl: URL,
    private readonly close: () => Promise<void>,
    private readonly state: { available: boolean },
  ) {}

  static async start(): Promise<FitSigner> {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const other = await generateKeyPair('RS256');
    const publicJwk = {
      ...(await exportJWK(publicKey)),
      kid: 'test-key-1',
      alg: 'RS256',
      use: 'sig',
    };
    const state = { available: true };
    const server = createServer((req, res) => {
      if (!state.available) {
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return new FitSigner(
      privateKey,
      other.privateKey,
      publicJwk,
      new URL(`http://127.0.0.1:${String(port)}/.well-known/jwks.json`),
      () =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
      state,
    );
  }

  setJwksAvailable(available: boolean): void {
    this.state.available = available;
  }

  async stop(): Promise<void> {
    await this.close();
  }

  static nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
  }

  claims(o: ClaimOverrides = {}): Record<string, unknown> {
    const now = FitSigner.nowSeconds();
    const claims: Record<string, unknown> = {
      iss: o.iss ?? TEST_ISSUER,
      aud: o.aud ?? TEST_APP_ID,
      iat: o.iat ?? now,
      jti: 'jti-0001',
      app: {
        installationId: 'ari:cloud:ecosystem::installation/11111111-1111-4111-8111-111111111111',
        id: TEST_APP_ID,
        environment: { type: 'DEVELOPMENT', id: TEST_ENV_ID },
        module: { type: 'jira:globalPage', key: 'pos-workspace' },
        ...o.app,
      },
      context: { cloudId: 'cloud-0001', moduleKey: 'pos-workspace', ...o.context },
    };
    if (o.exp !== null) claims['exp'] = o.exp ?? now + 300;
    if (o.nbf !== undefined) claims['nbf'] = o.nbf;
    if (o.principal !== null) claims['principal'] = o.principal ?? TEST_ACCOUNT_ID;
    return claims;
  }

  async sign(
    o: ClaimOverrides = {},
    opts: { otherKey?: boolean; kid?: string | null } = {},
  ): Promise<string> {
    const header =
      opts.kid === null
        ? { alg: 'RS256', typ: 'JWT' }
        : { alg: 'RS256', kid: opts.kid ?? 'test-key-1', typ: 'JWT' };
    return new SignJWT(this.claims(o))
      .setProtectedHeader(header)
      .sign(opts.otherKey === true ? this.otherPrivateKey : this.privateKey);
  }

  /** Unsigned `alg: none` token. */
  unsecured(o: ClaimOverrides = {}): string {
    const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
    return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(this.claims(o))}.`;
  }

  /** HS256 token keyed with the public JWK modulus (classic algorithm-confusion attack). */
  async hs256(o: ClaimOverrides = {}): Promise<string> {
    const secret = new TextEncoder().encode(String(this.publicJwk.n));
    return new SignJWT(this.claims(o))
      .setProtectedHeader({ alg: 'HS256', kid: 'test-key-1', typ: 'JWT' })
      .sign(secret);
  }

  /** Valid signature, then payload swapped (tampered). */
  async tampered(): Promise<string> {
    const token = await this.sign();
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify(this.claims({ context: { cloudId: 'cloud-attacker' } })),
    ).toString('base64url');
    return `${String(h)}.${forged}.${String(s)}`;
  }
}
