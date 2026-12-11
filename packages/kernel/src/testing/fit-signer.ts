import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { CryptoKey, JWK } from 'jose';
import type { Clock } from '@procedureos/contracts';

/**
 * Claim values the signer uses by default. The layout mirrors the assumed Forge FIT shape in
 * `apps/control-plane/src/kernel/fit/claim-paths.ts` [VERIFY: SPK-01 Q04].
 */
export const FIT_TEST = {
  appId: 'ari:cloud:ecosystem::app/00000000-0000-4000-8000-000000000001',
  otherAppId: 'ari:cloud:ecosystem::app/99999999-9999-4999-8999-999999999999',
  environmentId: 'env-dev-0001',
  otherEnvironmentId: 'env-stg-0002',
  issuer: 'forge/invocation-token',
  accountId: '712020:canary-account-id-0000',
  installationId: 'ari:cloud:ecosystem::installation/11111111-1111-4111-8111-111111111111',
  cloudId: 'cloud-0001',
  moduleKey: 'pos-workspace',
  moduleType: 'jira:globalPage',
} as const;

export type FitClaimOverrides = {
  principal?: string | null;
  app?: Record<string, unknown>;
  context?: Record<string, unknown>;
  iss?: string;
  aud?: string | readonly string[];
  iat?: number;
  /** `null` omits the claim. */
  exp?: number | null;
  nbf?: number;
};

export type FitSignOptions = {
  /** Sign with a key that is not in the JWKS (header still names a published `kid`). */
  otherKey?: boolean;
  /** Header `kid`; `null` omits it. Defaults to the current signing key. */
  kid?: string | null;
};

/** How the local JWKS endpoint answers. */
export type JwksMode =
  'ok' | 'unavailable' | 'duplicate-kid' | 'oversized' | 'invalid-json' | 'hang';

type SigningKey = { readonly kid: string; readonly privateKey: CryptoKey; readonly jwk: JWK };

async function newKey(kid: string): Promise<SigningKey> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  return { kid, privateKey, jwk };
}

/**
 * Test FIT signer (S02 design §2.3): local RSA keys, a JWKS server on an ephemeral loopback port,
 * claim builders and negative variants. Never used by production code.
 */
export class FitSigner {
  readonly jwksUrl: URL;
  readonly #published: SigningKey[];
  #signing: SigningKey;
  readonly #other: CryptoKey;
  readonly #clock: Clock | undefined;
  readonly #close: () => Promise<void>;
  #mode: JwksMode = 'ok';
  #cacheControl: string | null;
  #requests = 0;
  #rotations = 1;

  private constructor(init: {
    signing: SigningKey;
    other: CryptoKey;
    jwksUrl: URL;
    clock: Clock | undefined;
    cacheControl: string | null;
    close: () => Promise<void>;
    published: SigningKey[];
  }) {
    this.#signing = init.signing;
    this.#other = init.other;
    this.jwksUrl = init.jwksUrl;
    this.#clock = init.clock;
    this.#cacheControl = init.cacheControl;
    this.#close = init.close;
    this.#published = init.published;
  }

  /**
   * Starts the JWKS server. `clock` sets the default `iat`/`exp`; `cacheControl` is sent with the
   * key set (`null` sends none).
   */
  static async start(
    options: { clock?: Clock; cacheControl?: string | null } = {},
  ): Promise<FitSigner> {
    const signing = await newKey('test-key-1');
    const other = await generateKeyPair('RS256');
    const published = [signing];
    const ref: { signer: FitSigner | null } = { signer: null };
    const server = createServer((_req, res) => {
      if (ref.signer === null) {
        res.writeHead(503).end();
        return;
      }
      ref.signer.#serve(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const signer = new FitSigner({
      signing,
      other: other.privateKey,
      jwksUrl: new URL(`http://127.0.0.1:${String(port)}/.well-known/jwks.json`),
      clock: options.clock,
      cacheControl: options.cacheControl === undefined ? 'max-age=3600' : options.cacheControl,
      published,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    });
    ref.signer = signer;
    return signer;
  }

  #serve(res: ServerResponse): void {
    this.#requests += 1;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.#cacheControl !== null) headers['cache-control'] = this.#cacheControl;
    switch (this.#mode) {
      case 'hang':
        return;
      case 'unavailable':
        res.writeHead(503).end();
        return;
      case 'invalid-json':
        res.writeHead(200, headers).end('{"keys": [');
        return;
      case 'oversized':
        res
          .writeHead(200, headers)
          .end(JSON.stringify({ keys: this.#keys(), padding: 'x'.repeat(70 * 1024) }));
        return;
      case 'duplicate-kid': {
        const keys = this.#keys();
        res.writeHead(200, headers).end(JSON.stringify({ keys: [...keys, ...keys] }));
        return;
      }
      case 'ok':
        res.writeHead(200, headers).end(JSON.stringify({ keys: this.#keys() }));
    }
  }

  #keys(): JWK[] {
    return this.#published.map((k) => k.jwk);
  }

  /** Number of JWKS requests served so far. */
  get jwksRequests(): number {
    return this.#requests;
  }

  /** `kid` of the key that signs by default. */
  get currentKid(): string {
    return this.#signing.kid;
  }

  setJwksMode(mode: JwksMode): void {
    this.#mode = mode;
  }

  setJwksAvailable(available: boolean): void {
    this.#mode = available ? 'ok' : 'unavailable';
  }

  setCacheControl(value: string | null): void {
    this.#cacheControl = value;
  }

  /**
   * Publishes a new key and signs with it from now on. With `publish: false` the key signs but is
   * not in the JWKS yet (simulates a token that arrives before the key set refresh).
   */
  async rotate(options: { publish?: boolean } = {}): Promise<string> {
    this.#rotations += 1;
    const key = await newKey(`test-key-${String(this.#rotations)}`);
    this.#signing = key;
    if (options.publish !== false) this.#published.push(key);
    return key.kid;
  }

  /** Publishes the current signing key (after `rotate({ publish: false })`). */
  publishCurrent(): void {
    if (!this.#published.includes(this.#signing)) this.#published.push(this.#signing);
  }

  /** Removes a key from the JWKS. */
  retire(kid: string): void {
    const index = this.#published.findIndex((k) => k.kid === kid);
    if (index >= 0) this.#published.splice(index, 1);
  }

  async stop(): Promise<void> {
    await this.#close();
  }

  static nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
  }

  nowSeconds(): number {
    return this.#clock === undefined
      ? FitSigner.nowSeconds()
      : Math.floor(Date.parse(this.#clock.now()) / 1000);
  }

  claims(o: FitClaimOverrides = {}): Record<string, unknown> {
    const now = this.nowSeconds();
    const claims: Record<string, unknown> = {
      iss: o.iss ?? FIT_TEST.issuer,
      aud: o.aud ?? FIT_TEST.appId,
      iat: o.iat ?? now,
      jti: 'jti-0001',
      app: {
        installationId: FIT_TEST.installationId,
        id: FIT_TEST.appId,
        environment: { type: 'DEVELOPMENT', id: FIT_TEST.environmentId },
        module: { type: FIT_TEST.moduleType, key: FIT_TEST.moduleKey },
        ...o.app,
      },
      context: { cloudId: FIT_TEST.cloudId, moduleKey: FIT_TEST.moduleKey, ...o.context },
    };
    if (o.exp !== null) claims['exp'] = o.exp ?? now + 300;
    if (o.nbf !== undefined) claims['nbf'] = o.nbf;
    if (o.principal !== null) claims['principal'] = o.principal ?? FIT_TEST.accountId;
    return claims;
  }

  async sign(o: FitClaimOverrides = {}, opts: FitSignOptions = {}): Promise<string> {
    const header =
      opts.kid === null
        ? { alg: 'RS256', typ: 'JWT' }
        : { alg: 'RS256', kid: opts.kid ?? this.#signing.kid, typ: 'JWT' };
    return new SignJWT(this.claims(o))
      .setProtectedHeader(header)
      .sign(opts.otherKey === true ? this.#other : this.#signing.privateKey);
  }

  /** Unsigned `alg: none` token. */
  unsecured(o: FitClaimOverrides = {}): string {
    const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
    return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(this.claims(o))}.`;
  }

  /** HS256 token keyed with the public modulus (classic algorithm-confusion attack). */
  async hs256(o: FitClaimOverrides = {}): Promise<string> {
    const secret = new TextEncoder().encode(String(this.#signing.jwk.n));
    return new SignJWT(this.claims(o))
      .setProtectedHeader({ alg: 'HS256', kid: this.#signing.kid, typ: 'JWT' })
      .sign(secret);
  }

  /** Valid signature, then the payload swapped. */
  async tampered(): Promise<string> {
    const token = await this.sign();
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify(this.claims({ context: { cloudId: 'cloud-attacker' } })),
    ).toString('base64url');
    return `${String(h)}.${forged}.${String(s)}`;
  }

  /** Every negative variant that must produce the same 401 (S02-AC-002). */
  async negativeVariants(): Promise<readonly { name: string; header: string | undefined }[]> {
    const now = this.nowSeconds();
    const bearer = (t: string): string => `Bearer ${t}`;
    return [
      { name: 'missing', header: undefined },
      { name: 'not-bearer', header: 'Basic dXNlcjpwYXNz' },
      { name: 'garbage', header: 'Bearer aaa.bbb.ccc' },
      { name: 'tampered', header: bearer(await this.tampered()) },
      { name: 'unknown-key', header: bearer(await this.sign({}, { otherKey: true })) },
      { name: 'alg-none', header: bearer(this.unsecured()) },
      { name: 'hs256', header: bearer(await this.hs256()) },
      { name: 'no-kid', header: bearer(await this.sign({}, { kid: null })) },
      { name: 'expired', header: bearer(await this.sign({ iat: now - 600, exp: now - 61 })) },
      { name: 'not-yet-valid', header: bearer(await this.sign({ nbf: now + 120 })) },
      { name: 'wrong-issuer', header: bearer(await this.sign({ iss: 'someone-else' })) },
      { name: 'wrong-audience', header: bearer(await this.sign({ aud: FIT_TEST.otherAppId })) },
      { name: 'wrong-app', header: bearer(await this.sign({ app: { id: FIT_TEST.otherAppId } })) },
      {
        name: 'lifetime',
        header: bearer(await this.sign({ iat: now, exp: now + 86_401 })),
      },
      {
        name: 'other-environment',
        header: bearer(
          await this.sign({
            app: { environment: { type: 'STAGING', id: FIT_TEST.otherEnvironmentId } },
          }),
        ),
      },
      {
        name: 'wrong-environment-type',
        header: bearer(
          await this.sign({
            app: { environment: { type: 'PRODUCTION', id: FIT_TEST.environmentId } },
          }),
        ),
      },
      { name: 'missing-claim', header: bearer(await this.sign({ context: { cloudId: '' } })) },
    ];
  }
}
