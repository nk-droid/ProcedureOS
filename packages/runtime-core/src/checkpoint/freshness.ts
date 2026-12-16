import type { BlockReasonCode, Instant } from '@procedureos/contracts';
import type { DecisionSnapshot } from '../decision/inputs.js';
import type { RuntimeIr } from '../types/ir-view.js';

/*
 * Snapshot assessment at a checkpoint (T10-013, S10-DR-062): fresh when every required source was
 * checked within the tolerance (inclusive at the boundary), covered when every required source
 * reports complete coverage, conflicted when a fact is. The checkpoint row records the outcome;
 * controlled actions refuse on its block codes (design §5.5.6).
 */

export type FreshnessAssessment = {
  readonly freshnessOk: boolean;
  readonly coverageOk: boolean;
  readonly conflict: boolean;
  readonly toleranceSeconds: number | null;
  readonly oldestSourceCheckedAt: Instant | null;
  readonly blockCodes: readonly BlockReasonCode[];
};

export function assessFreshness(
  snapshot: DecisionSnapshot | null,
  ir: Pick<RuntimeIr, 'contextMaxAgeSeconds'>,
  at: Instant,
): FreshnessAssessment {
  if (snapshot === null) {
    return {
      freshnessOk: false,
      coverageOk: false,
      conflict: false,
      toleranceSeconds: ir.contextMaxAgeSeconds,
      oldestSourceCheckedAt: null,
      blockCodes: ['CONTEXT_INCOMPLETE'],
    };
  }
  const required = snapshot.sources.filter((s) => s.role === 'REQUIRED');
  const checked = (required.length > 0 ? required : snapshot.sources).map((s) => s.checkedAt);
  const oldest =
    checked.length === 0
      ? snapshot.evaluation.checkedAt
      : checked.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
  const tolerance = ir.contextMaxAgeSeconds;
  const freshnessOk = tolerance === null || Date.parse(at) - Date.parse(oldest) <= tolerance * 1000;
  const coverageOk = required.every(
    (s) => s.coverage === 'COMPLETE_WITHIN_DECLARED_SCOPE' && !s.truncated,
  );
  const conflict = Object.values(snapshot.facts).some(
    (fact) =>
      fact.state === 'conflict' ||
      Object.values(fact.fields).some((field) => field.valueState === 'NULL_CONFLICT'),
  );
  const blockCodes: BlockReasonCode[] = [];
  if (!coverageOk) blockCodes.push('CONTEXT_INCOMPLETE');
  if (!freshnessOk) blockCodes.push('CONTEXT_STALE');
  if (conflict) blockCodes.push('CONTEXT_CONFLICT');
  return {
    freshnessOk,
    coverageOk,
    conflict,
    toleranceSeconds: tolerance,
    oldestSourceCheckedAt: oldest,
    blockCodes,
  };
}
