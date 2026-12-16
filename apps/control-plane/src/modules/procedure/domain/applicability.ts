import type { ApplicabilityCondition, ApplicabilityScope } from '@procedureos/contracts';

/*
 * Where a version applies (S09 design §5.7, T09-020, T09-022). Pure matching, overlap and coverage
 * of applicability conditions.
 */
export type Match = 'MATCH' | 'NO_MATCH' | 'DIMENSION_MISSING';

export function matchApplicability(
  condition: ApplicabilityCondition,
  scope: Pick<ApplicabilityScope, 'scopeKind' | 'dimensions'>,
): Match {
  if (condition.kind === 'ALL_SCOPES') return 'MATCH';
  if (condition.scopeKind !== undefined && scope.scopeKind !== condition.scopeKind)
    return 'NO_MATCH';
  let missing = false;
  for (const constraint of condition.constraints) {
    const value = scope.dimensions[constraint.dimension];
    if (value === undefined) missing = true;
    else if (!constraint.anyOf.includes(value)) return 'NO_MATCH';
  }
  return missing ? 'DIMENSION_MISSING' : 'MATCH';
}

const constraintsOf = (condition: ApplicabilityCondition) =>
  condition.kind === 'ALL_SCOPES'
    ? new Map<string, readonly string[]>()
    : new Map(condition.constraints.map((c) => [c.dimension, c.anyOf]));

/** Some scope matches both: every dimension both constrain shares a value. */
export function overlaps(a: ApplicabilityCondition, b: ApplicabilityCondition): boolean {
  if (a.kind === 'ALL_SCOPES' || b.kind === 'ALL_SCOPES') return true;
  if (a.scopeKind !== undefined && b.scopeKind !== undefined && a.scopeKind !== b.scopeKind)
    return false;
  const left = constraintsOf(a);
  for (const [dimension, values] of constraintsOf(b)) {
    const other = left.get(dimension);
    if (other !== undefined && !other.some((v) => values.includes(v))) return false;
  }
  return true;
}

/** `newer` governs every scope `older` does: nothing of `older` is left uncovered. */
export function covers(newer: ApplicabilityCondition, older: ApplicabilityCondition): boolean {
  if (newer.kind === 'ALL_SCOPES') return true;
  if (older.kind === 'ALL_SCOPES') return false;
  if (newer.scopeKind !== undefined && newer.scopeKind !== older.scopeKind) return false;
  const old = constraintsOf(older);
  for (const [dimension, values] of constraintsOf(newer)) {
    const theirs = old.get(dimension);
    if (!theirs?.every((v) => values.includes(v))) return false;
  }
  return true;
}
