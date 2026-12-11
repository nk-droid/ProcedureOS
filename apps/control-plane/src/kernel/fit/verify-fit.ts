import { formatInstant } from '@procedureos/contracts';
import type { Clock, Environment } from '@procedureos/contracts';
import { compactVerify, decodeProtectedHeader, errors } from 'jose';
import type { JWTPayload } from 'jose';
import { extractFitClaims } from './claim-paths.js';
import type { FitKeySource } from './jwks-cache.js';
import { FitVerificationError } from './types.js';
import type { FitDerivedContext, FitFailureReason, FitVerifier } from './types.js';

export type FitVerifierOptions = {
  keys: FitKeySource;
  clock: Clock;
  issuer: string;
  /** Expected `aud`; defaults to `appId`. [VERIFY: SPK-01 Q04] */
  audience?: string;
  /** Forge app ARI: expected `app.id`. */
  appId: string;
  algorithms: readonly string[];
  allowedEnvironmentIds: readonly string[];
  /** Environment type this deployment is bound to (S02-DR-005). */
  environmentType: Environment;
  /** Accepted clock skew; a token exactly this far out is still accepted. */
  clockSkewSeconds: number;
  /** Upper bound for `exp − iat`. [VERIFY: SPK-01 Q04] */
  maxLifetimeSeconds: number;
};

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*)$/;

/** Maps signature verification failures to FIT failure reasons. */
export function mapJoseError(error: unknown): FitFailureReason {
  if (error instanceof FitVerificationError) return error.reason;
  if (error instanceof errors.JOSEAlgNotAllowed || error instanceof errors.JOSENotSupported) {
    return 'FIT_ALG_NOT_ALLOWED';
  }
  if (error instanceof errors.JWSInvalid) return 'FIT_MALFORMED';
  // Signature mismatch, or a key that cannot verify this algorithm.
  return 'FIT_SIGNATURE_INVALID';
}

function decodePayload(bytes: Uint8Array): JWTPayload {
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new FitVerificationError('FIT_MALFORMED');
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new FitVerificationError('FIT_MALFORMED');
  }
  return payload as JWTPayload;
}

function numericDate(payload: JWTPayload, claim: 'exp' | 'iat' | 'nbf'): number | undefined {
  const value: unknown = payload[claim];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FitVerificationError('FIT_MALFORMED');
  }
  return value;
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === 'string') return aud === expected;
  return Array.isArray(aud) && aud.includes(expected);
}

/**
 * FIT verification (S02 design §5.1). jose verifies the signature only; the claim policy is here
 * so every rule, including the inclusive skew bound, is in one place. Check order: header
 * (alg, kid) → key → signature → issuer → audience → time → claims → app → lifetime →
 * environment.
 */
export function createFitVerifier(options: FitVerifierOptions): FitVerifier {
  const allowedEnvironmentIds = new Set(options.allowedEnvironmentIds);
  const allowedAlgorithms = new Set(options.algorithms);
  const audience = options.audience ?? options.appId;
  const skew = options.clockSkewSeconds;

  return {
    async verify(authorizationHeader) {
      if (authorizationHeader === undefined || authorizationHeader.trim() === '') {
        throw new FitVerificationError('FIT_MISSING');
      }
      const token = BEARER.exec(authorizationHeader)?.[1];
      if (token === undefined) throw new FitVerificationError('FIT_MALFORMED');

      let header;
      try {
        header = decodeProtectedHeader(token);
      } catch {
        throw new FitVerificationError('FIT_MALFORMED');
      }
      const alg = header.alg ?? '';
      if (!allowedAlgorithms.has(alg) || alg === 'none' || alg.startsWith('HS')) {
        throw new FitVerificationError('FIT_ALG_NOT_ALLOWED');
      }
      if (typeof header.kid !== 'string' || header.kid === '') {
        throw new FitVerificationError('FIT_KID_MISSING');
      }

      const lookup = await options.keys.getKey(header.kid, alg);
      if (lookup.status === 'UNAVAILABLE') throw new FitVerificationError('FIT_JWKS_UNAVAILABLE');
      if (lookup.status === 'UNKNOWN') throw new FitVerificationError('FIT_SIGNATURE_INVALID');

      let payload: JWTPayload;
      try {
        const verified = await compactVerify(token, lookup.key, {
          algorithms: [...allowedAlgorithms],
        });
        payload = decodePayload(verified.payload);
      } catch (error) {
        throw new FitVerificationError(mapJoseError(error));
      }

      if (payload.iss === undefined) throw new FitVerificationError('FIT_MISSING_CLAIM');
      if (payload.iss !== options.issuer) throw new FitVerificationError('FIT_ISSUER_MISMATCH');
      if (payload.aud === undefined) throw new FitVerificationError('FIT_MISSING_CLAIM');
      if (!audienceMatches(payload.aud, audience)) {
        throw new FitVerificationError('FIT_AUDIENCE_MISMATCH');
      }

      const exp = numericDate(payload, 'exp');
      const iat = numericDate(payload, 'iat');
      const nbf = numericDate(payload, 'nbf');
      if (exp === undefined || iat === undefined) {
        throw new FitVerificationError('FIT_MISSING_CLAIM');
      }
      const now = Date.parse(options.clock.now()) / 1000;
      if (now - exp > skew) throw new FitVerificationError('FIT_EXPIRED');
      if (nbf !== undefined && nbf - now > skew) {
        throw new FitVerificationError('FIT_NOT_YET_VALID');
      }
      if (iat - now > skew) throw new FitVerificationError('FIT_NOT_YET_VALID');
      if (exp < iat) throw new FitVerificationError('FIT_MALFORMED');

      const claims = extractFitClaims(payload);
      if (claims.appId !== options.appId) throw new FitVerificationError('FIT_APP_MISMATCH');
      if (claims.expiresAt - claims.issuedAt > options.maxLifetimeSeconds) {
        throw new FitVerificationError('FIT_LIFETIME_EXCEEDED');
      }
      if (
        !allowedEnvironmentIds.has(claims.environment.id) ||
        claims.environment.type !== options.environmentType
      ) {
        throw new FitVerificationError('FIT_ENVIRONMENT_NOT_ALLOWED', {
          environmentId: claims.environment.id,
        });
      }

      const context: FitDerivedContext = {
        installationId: claims.installationId,
        cloudId: claims.cloudId,
        appId: claims.appId,
        environment: claims.environment,
        principal:
          claims.accountId === null
            ? { kind: 'APP' }
            : { kind: 'USER', accountId: claims.accountId },
        moduleKey: claims.moduleKey,
        moduleType: claims.moduleType,
        issuedAt: formatInstant(new Date(claims.issuedAt * 1000)),
        expiresAt: formatInstant(new Date(claims.expiresAt * 1000)),
      };
      return context;
    },
  };
}
