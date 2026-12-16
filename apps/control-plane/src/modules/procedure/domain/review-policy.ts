import { DEFAULT_GATE_POLICY, DEFAULT_REVIEW_POLICY } from '@procedureos/contracts';
import type {
  ProcedurePolicyOverrides,
  PublicationGatePolicy,
  ReviewPolicy,
} from '@procedureos/contracts';
import type { PolicyDefaults } from '../ports/tenant-defaults.js';

/** What a tenant that has set nothing gets (S09-DR-004). */
export const BUILT_IN_POLICY_DEFAULTS: PolicyDefaults = Object.freeze({
  review: DEFAULT_REVIEW_POLICY,
  gates: DEFAULT_GATE_POLICY,
});

const DRIFT_RANK = { OFF: 0, WARN: 1, BLOCK: 2 } as const;

const subsetOf = (required: readonly string[], given: readonly string[]): boolean =>
  required.every((item) => given.includes(item));

/**
 * Where `overrides` is weaker than `defaults`, as dotted paths below `policyOverrides` (S09-DR-004,
 * "strengthen only"): fewer approvals, no independent reviewer, fewer required roles or fixture
 * classes, a lower test minimum or coverage floor, a looser drift gate, a later review expiry, or
 * a publisher allowed to have contributed. A field the override leaves out inherits the default,
 * so it is never weaker. Pure, deterministic; paths are sorted.
 */
export function weakenedPaths(
  defaults: PolicyDefaults,
  overrides: ProcedurePolicyOverrides,
): string[] {
  const paths: string[] = [];
  const review = overrides.review;
  const base: ReviewPolicy = defaults.review;
  if (review !== undefined) {
    if (review.minApprovals !== undefined && review.minApprovals < base.minApprovals) {
      paths.push('review.minApprovals');
    }
    if (review.requireIndependentReviewer === false && base.requireIndependentReviewer) {
      paths.push('review.requireIndependentReviewer');
    }
    if (
      review.requiredReviewerRoleKeys !== undefined &&
      !subsetOf(base.requiredReviewerRoleKeys, review.requiredReviewerRoleKeys)
    ) {
      paths.push('review.requiredReviewerRoleKeys');
    }
    if (review.publisherMayBeContributor === true && !base.publisherMayBeContributor) {
      paths.push('review.publisherMayBeContributor');
    }
    if (
      review.materialChangeSecondReviewer === false &&
      base.materialChangeSecondReviewer === true
    ) {
      paths.push('review.materialChangeSecondReviewer');
    }
    if (
      review.reviewExpiryDays !== undefined &&
      base.reviewExpiryDays !== undefined &&
      review.reviewExpiryDays > base.reviewExpiryDays
    ) {
      paths.push('review.reviewExpiryDays');
    }
  }

  const gates = overrides.gates;
  const gateBase: PublicationGatePolicy = defaults.gates;
  if (gates !== undefined) {
    const tests = gates.tests;
    if (tests !== undefined) {
      if (tests.requireAllPass === false && gateBase.tests.requireAllPass) {
        paths.push('gates.tests.requireAllPass');
      }
      if (tests.minimumTests !== undefined && tests.minimumTests < gateBase.tests.minimumTests) {
        paths.push('gates.tests.minimumTests');
      }
      if (
        tests.requiredFixtureClasses !== undefined &&
        !subsetOf(gateBase.tests.requiredFixtureClasses, tests.requiredFixtureClasses)
      ) {
        paths.push('gates.tests.requiredFixtureClasses');
      }
      for (const floor of ['minNodeCoverage', 'minBranchCoverage'] as const) {
        const given = tests[floor];
        const required = gateBase.tests[floor];
        if (given !== undefined && required !== undefined && given < required) {
          paths.push(`gates.tests.${floor}`);
        }
      }
    }
    if (
      gates.sourceDrift !== undefined &&
      DRIFT_RANK[gates.sourceDrift] < DRIFT_RANK[gateBase.sourceDrift ?? 'OFF']
    ) {
      paths.push('gates.sourceDrift');
    }
  }
  return paths.sort();
}

/** The entries of `value` that are set; an optional override left out inherits the default. */
function defined<T extends object>(
  value: T | undefined,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(
    Object.entries(value ?? {}).filter(([, entry]) => entry !== undefined),
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** The defaults with the overrides applied; only meaningful once {@link weakenedPaths} is empty. */
export function effectivePolicies(
  defaults: PolicyDefaults,
  overrides: ProcedurePolicyOverrides,
): PolicyDefaults {
  const sourceDrift = overrides.gates?.sourceDrift;
  return {
    review: { ...defaults.review, ...defined(overrides.review) },
    gates: {
      ...defaults.gates,
      ...(sourceDrift === undefined ? {} : { sourceDrift }),
      tests: { ...defaults.gates.tests, ...defined(overrides.gates?.tests) },
    },
  };
}
