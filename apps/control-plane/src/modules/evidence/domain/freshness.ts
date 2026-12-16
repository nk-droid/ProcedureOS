import type { EvidenceCheckResult, EvidenceContractDefinitionV1 } from '@procedureos/contracts';

/**
 * Freshness (S12-DR-009, T12-010). Pure: time is a parameter. An evidence version is fresh while
 * `now < validUntil`, where `validUntil` is the earliest of
 *   expiresAt - minRemainingValidity,   observedAt (or submittedAt) + maxAge.
 * `validUntil` does not depend on `now`, so freshness is monotonic: once a version is stale it
 * stays stale at every later time (property P3 of the gate).
 */
export type FreshnessInputs = {
  /** UTC milliseconds of the contract's expiry field, if present. */
  readonly expiresAtMs: number | null;
  /** UTC milliseconds of the contract's observation field, if present. */
  readonly observedAtMs: number | null;
  /** UTC milliseconds the version was submitted: the fallback origin of `maxAgeSeconds`. */
  readonly submittedAtMs: number;
};

export type FreshnessOutcome = {
  readonly result: Extract<EvidenceCheckResult, 'PASS' | 'FAIL' | 'NOT_APPLICABLE'>;
  /** UTC milliseconds the version stops being fresh; `null` when it never does. */
  readonly validUntilMs: number | null;
  readonly reasonCodes: readonly ('EXPIRED' | 'EXPIRING_TOO_SOON' | 'STALE_OBSERVATION')[];
};

export function freshnessValidUntil(
  freshness: EvidenceContractDefinitionV1['freshness'],
  inputs: FreshnessInputs,
): number | null {
  if (freshness === undefined) return null;
  const candidates: number[] = [];
  if (freshness.expiresAtField !== undefined && inputs.expiresAtMs !== null) {
    candidates.push(inputs.expiresAtMs - (freshness.minRemainingValiditySeconds ?? 0) * 1000);
  }
  if (freshness.maxAgeSeconds !== undefined) {
    candidates.push((inputs.observedAtMs ?? inputs.submittedAtMs) + freshness.maxAgeSeconds * 1000);
  }
  return candidates.length === 0 ? null : Math.min(...candidates);
}

export function checkFreshness(
  freshness: EvidenceContractDefinitionV1['freshness'],
  inputs: FreshnessInputs,
  nowMs: number,
): FreshnessOutcome {
  const validUntilMs = freshnessValidUntil(freshness, inputs);
  if (validUntilMs === null)
    return { result: 'NOT_APPLICABLE', validUntilMs: null, reasonCodes: [] };
  if (validUntilMs > nowMs) return { result: 'PASS', validUntilMs, reasonCodes: [] };
  // Stale: say why, most specific cause first.
  if (inputs.expiresAtMs !== null && inputs.expiresAtMs <= nowMs) {
    return { result: 'FAIL', validUntilMs, reasonCodes: ['EXPIRED'] };
  }
  if (
    freshness?.maxAgeSeconds !== undefined &&
    (inputs.observedAtMs ?? inputs.submittedAtMs) + freshness.maxAgeSeconds * 1000 <= nowMs
  ) {
    return { result: 'FAIL', validUntilMs, reasonCodes: ['STALE_OBSERVATION'] };
  }
  return { result: 'FAIL', validUntilMs, reasonCodes: ['EXPIRING_TOO_SOON'] };
}
