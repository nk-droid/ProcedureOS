import type { Instant } from '@procedureos/contracts';

/**
 * Initial FIT verifier port — created by S01 (10 Dec), owned by S02 from 11 Dec
 * (S01 design §4.3). `moduleType` is an additive field used for surface derivation.
 */
export type FitDerivedContext = {
  installationId: string;
  cloudId: string;
  appId: string;
  environment: { type: 'development' | 'staging' | 'production'; id: string };
  principal: { kind: 'USER'; accountId: string } | { kind: 'APP' };
  moduleKey: string | null;
  moduleType: string | null;
  issuedAt: Instant;
  expiresAt: Instant;
};

/**
 * Why a FIT was refused (S01 union, extended by S02 PA-S02-14). The two `_UNAVAILABLE` reasons
 * are dependency failures (503, E-25); every other reason produces the same 401 body
 * (S02-AC-002) and is only logged.
 */
export const FIT_FAILURE_REASONS = [
  'FIT_MISSING',
  'FIT_MALFORMED',
  'FIT_ALG_NOT_ALLOWED',
  'FIT_SIGNATURE_INVALID',
  'FIT_EXPIRED',
  'FIT_NOT_YET_VALID',
  'FIT_ISSUER_MISMATCH',
  'FIT_AUDIENCE_MISMATCH',
  'FIT_ENVIRONMENT_NOT_ALLOWED',
  'FIT_MISSING_CLAIM',
  'FIT_KID_MISSING',
  'FIT_APP_MISMATCH',
  'FIT_LIFETIME_EXCEEDED',
  'FIT_INSTALLATION_UNKNOWN',
  'FIT_MODULE_UNKNOWN',
  'FIT_JWKS_UNAVAILABLE',
  'FIT_RESOLVER_UNAVAILABLE',
] as const;
export type FitFailureReason = (typeof FIT_FAILURE_REASONS)[number];

/**
 * Claims that may be logged with a rejection. Set only after the signature, issuer, audience and
 * app ID checks passed, so the values come from an authentic token (and match what
 * `fit.verified` logs). Lets an operator read the environment ID to allow-list.
 */
export interface FitRejectionDetail {
  environmentId?: string;
  /** Module key of an authentic FIT whose module is not in the surface registry. */
  moduleKey?: string | null;
}

export class FitVerificationError extends Error {
  constructor(
    public readonly reason: FitFailureReason,
    public readonly detail: FitRejectionDetail = {},
  ) {
    super(reason);
    this.name = 'FitVerificationError';
  }

  /** JWKS and tenant-resolver outages are dependency failures (503), never an acceptance. */
  get isDependencyFailure(): boolean {
    return this.reason === 'FIT_JWKS_UNAVAILABLE' || this.reason === 'FIT_RESOLVER_UNAVAILABLE';
  }
}

export interface FitVerifier {
  /** @throws FitVerificationError */
  verify(authorizationHeader: string | undefined): Promise<FitDerivedContext>;
}
