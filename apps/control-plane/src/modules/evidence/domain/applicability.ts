import { SCOPE_MISMATCH_PREFIX } from '@procedureos/contracts';
import type { EvidenceCheckResult, EvidenceContractDefinitionV1 } from '@procedureos/contracts';
import { valuesAt } from './field-paths.js';

/**
 * Exact scope applicability (S12-DR-010, T12-010): evidence applies to a run only when every
 * dimension the contract binds carries the same value on the evidence as on the run. A claim of
 * another site or part revision never applies. Pure, and symmetric in the two value sets: it
 * compares identity, so which side is "evidence" does not change the verdict.
 */
export type ApplicabilityOutcome = {
  readonly result: Extract<EvidenceCheckResult, 'PASS' | 'FAIL' | 'NOT_EVALUATED'>;
  /** `SCOPE_DIMENSION_MISMATCH:<dim>` per failing dimension; `SCOPE_UNRESOLVED` when the run lacks one. */
  readonly reasonCodes: readonly string[];
};

export function checkApplicability(
  binding: EvidenceContractDefinitionV1['scopeBinding'],
  claims: Readonly<Record<string, string | undefined>>,
  runDimensions: Readonly<Record<string, string | undefined>>,
): ApplicabilityOutcome {
  // A rule-based binding needs the S13 evaluator, which is not wired: never pass it unchecked.
  if (binding.match !== 'EXACT')
    return { result: 'NOT_EVALUATED', reasonCodes: ['SCOPE_UNRESOLVED'] };
  const mismatches: string[] = [];
  let unresolved = false;
  for (const { dimension } of binding.dimensions) {
    const run = runDimensions[dimension];
    const claim = claims[dimension];
    if (run === undefined) {
      unresolved = true;
    } else if (claim === undefined || claim !== run) {
      mismatches.push(`${SCOPE_MISMATCH_PREFIX}${dimension}`);
    }
  }
  if (mismatches.length > 0) return { result: 'FAIL', reasonCodes: mismatches };
  if (unresolved) return { result: 'NOT_EVALUATED', reasonCodes: ['SCOPE_UNRESOLVED'] };
  return { result: 'PASS', reasonCodes: [] };
}

/** The value each bound dimension claims, read from the submitted fields. */
export function extractScopeClaims(
  binding: EvidenceContractDefinitionV1['scopeBinding'],
  fields: Readonly<Record<string, unknown>>,
): Record<string, string | undefined> {
  const claims: Record<string, string | undefined> = {};
  for (const { dimension, claimFrom } of binding.dimensions) {
    const [value] = claimFrom.startsWith('fields.')
      ? valuesAt(fields, claimFrom.slice('fields.'.length))
      : [];
    claims[dimension] = typeof value === 'string' ? value : undefined;
  }
  return claims;
}
