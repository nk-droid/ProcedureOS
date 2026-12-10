import { formatInstant } from '@procedureos/contracts';
import { createRemoteJWKSet, decodeProtectedHeader, errors, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import { extractFitClaims } from './claim-paths.js';
import { FitVerificationError } from './types.js';
import type { FitDerivedContext, FitFailureReason, FitVerifier } from './types.js';

export type FitVerifierOptions = {
  /** Remote JWKS URL (production) — or an injected key resolver (tests only). */
  jwks: URL | JWTVerifyGetKey;
  jwksTimeoutMs?: number;
  issuer: string;
  /** Forge app ARI: expected `aud` and `app.id`. */
  appId: string;
  algorithms: readonly string[];
  allowedEnvironmentIds: readonly string[];
  clockToleranceSeconds: number;
  /** Upper bound for `exp − iat` (S02 design §5: FIT_LIFETIME_EXCEEDED) [VERIFY: SPK-01 Q04]. */
  maxLifetimeSeconds: number;
  /** Injected clock (seconds since epoch) for deterministic tests. */
  currentDate?: () => Date;
};

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*)$/;

/** Maps jose failures to stable FIT failure reasons (S01 design §4.3). */
export function mapJoseError(error: unknown): FitFailureReason {
  if (error instanceof FitVerificationError) return error.reason;
  if (error instanceof errors.JWTExpired) return 'FIT_EXPIRED';
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.reason === 'missing') return 'FIT_MISSING_CLAIM';
    switch (error.claim) {
      case 'iss':
        return 'FIT_ISSUER_MISMATCH';
      case 'aud':
        return 'FIT_AUDIENCE_MISMATCH';
      case 'nbf':
      case 'iat':
        return 'FIT_NOT_YET_VALID';
      default:
        return 'FIT_MALFORMED';
    }
  }
  if (error instanceof errors.JOSEAlgNotAllowed) return 'FIT_ALG_NOT_ALLOWED';
  if (error instanceof errors.JWSSignatureVerificationFailed) return 'FIT_SIGNATURE_INVALID';
  if (error instanceof errors.JWKSNoMatchingKey) return 'FIT_SIGNATURE_INVALID';
  if (error instanceof errors.JWKSMultipleMatchingKeys) return 'FIT_SIGNATURE_INVALID';
  if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) {
    return 'FIT_JWKS_UNAVAILABLE';
  }
  if (error instanceof errors.JOSENotSupported) return 'FIT_ALG_NOT_ALLOWED';
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) {
    return 'FIT_MALFORMED';
  }
  if (error instanceof errors.JOSEError) {
    // e.g. "Expected 200 OK from the JSON Web Key Set HTTP response"
    return error.code === 'ERR_JOSE_GENERIC' ? 'FIT_JWKS_UNAVAILABLE' : 'FIT_MALFORMED';
  }
  // Non-JOSE errors at this point come from the JWKS fetch (network failure, abort).
  return 'FIT_JWKS_UNAVAILABLE';
}

export function createFitVerifier(options: FitVerifierOptions): FitVerifier {
  const keyResolver: JWTVerifyGetKey =
    options.jwks instanceof URL
      ? createRemoteJWKSet(options.jwks, {
          timeoutDuration: options.jwksTimeoutMs ?? 5_000,
          cooldownDuration: 30_000,
          cacheMaxAge: 10 * 60_000,
        })
      : options.jwks;
  const allowedEnvironmentIds = new Set(options.allowedEnvironmentIds);
  const allowedAlgorithms = new Set(options.algorithms);

  return {
    async verify(authorizationHeader) {
      if (authorizationHeader === undefined || authorizationHeader.trim() === '') {
        throw new FitVerificationError('FIT_MISSING');
      }
      const match = BEARER.exec(authorizationHeader);
      const token = match?.[1];
      if (token === undefined) throw new FitVerificationError('FIT_MALFORMED');

      // Header checks in S02 design §5.1 order: algorithm allow-list, then `kid` (keys are
      // selected by `kid`, so a token without one is rejected before any JWKS lookup).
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

      let payload;
      try {
        ({ payload } = await jwtVerify(token, keyResolver, {
          algorithms: [...options.algorithms],
          issuer: options.issuer,
          audience: options.appId,
          clockTolerance: options.clockToleranceSeconds,
          requiredClaims: ['exp', 'iat'],
          ...(options.currentDate ? { currentDate: options.currentDate() } : {}),
        }));
      } catch (error) {
        throw new FitVerificationError(mapJoseError(error));
      }

      const claims = extractFitClaims(payload);
      if (claims.appId !== options.appId) throw new FitVerificationError('FIT_APP_MISMATCH');
      if (claims.expiresAt - claims.issuedAt > options.maxLifetimeSeconds) {
        throw new FitVerificationError('FIT_LIFETIME_EXCEEDED');
      }
      if (!allowedEnvironmentIds.has(claims.environment.id)) {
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
