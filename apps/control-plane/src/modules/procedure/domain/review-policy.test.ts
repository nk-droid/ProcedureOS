import type { ProcedurePolicyOverrides } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { PolicyDefaults } from '../ports/tenant-defaults.js';
import { BUILT_IN_POLICY_DEFAULTS, effectivePolicies, weakenedPaths } from './review-policy.js';

/** S09-DR-004: overrides only strengthen the tenant defaults. */
const STRICT: PolicyDefaults = {
  review: {
    minApprovals: 2,
    requireIndependentReviewer: true,
    requiredReviewerRoleKeys: ['quality-lead'],
    publisherMayBeContributor: false,
    materialChangeSecondReviewer: true,
    reviewExpiryDays: 30,
  },
  gates: {
    tests: {
      requireAllPass: true,
      minimumTests: 5,
      requiredFixtureClasses: ['KNOWN_STANDARD', 'KNOWN_ADVERSE'],
      minNodeCoverage: 0.7,
      minBranchCoverage: 0.5,
    },
    sourceDrift: 'WARN',
  },
};

describe('weakenedPaths', () => {
  it('accepts no overrides and overrides equal to the defaults', () => {
    expect(weakenedPaths(STRICT, {})).toEqual([]);
    expect(weakenedPaths(STRICT, { review: STRICT.review, gates: STRICT.gates })).toEqual([]);
    expect(weakenedPaths(BUILT_IN_POLICY_DEFAULTS, {})).toEqual([]);
  });

  it('accepts every way of strengthening', () => {
    const stronger: ProcedurePolicyOverrides = {
      review: {
        minApprovals: 3,
        requiredReviewerRoleKeys: ['quality-lead', 'qa-director'],
        reviewExpiryDays: 14,
      },
      gates: {
        sourceDrift: 'BLOCK',
        tests: {
          minimumTests: 9,
          requiredFixtureClasses: ['KNOWN_STANDARD', 'KNOWN_ADVERSE', 'STALE'],
          minNodeCoverage: 0.9,
          minBranchCoverage: 0.6,
        },
      },
    };
    expect(weakenedPaths(STRICT, stronger)).toEqual([]);
  });

  it('names every field that weakens, sorted', () => {
    const weaker: ProcedurePolicyOverrides = {
      review: {
        minApprovals: 1,
        requireIndependentReviewer: false,
        requiredReviewerRoleKeys: [],
        publisherMayBeContributor: true,
        materialChangeSecondReviewer: false,
        reviewExpiryDays: 90,
      },
      gates: {
        sourceDrift: 'OFF',
        tests: {
          requireAllPass: false,
          minimumTests: 1,
          requiredFixtureClasses: ['KNOWN_STANDARD'],
          minNodeCoverage: 0.1,
          minBranchCoverage: 0.1,
        },
      },
    };
    expect(weakenedPaths(STRICT, weaker)).toEqual([
      'gates.sourceDrift',
      'gates.tests.minBranchCoverage',
      'gates.tests.minNodeCoverage',
      'gates.tests.minimumTests',
      'gates.tests.requireAllPass',
      'gates.tests.requiredFixtureClasses',
      'review.materialChangeSecondReviewer',
      'review.minApprovals',
      'review.publisherMayBeContributor',
      'review.requireIndependentReviewer',
      'review.requiredReviewerRoleKeys',
      'review.reviewExpiryDays',
    ]);
  });

  it('judges only what the override names, and only against a default that exists', () => {
    expect(weakenedPaths(STRICT, { review: { minApprovals: 2 } })).toEqual([]);
    expect(weakenedPaths(STRICT, { review: { minApprovals: 1 } })).toEqual(['review.minApprovals']);
    // Built-in defaults set no coverage floor or expiry: any value is a strengthening.
    expect(
      weakenedPaths(BUILT_IN_POLICY_DEFAULTS, {
        review: { reviewExpiryDays: 365 },
        gates: { tests: { minNodeCoverage: 0.01 }, sourceDrift: 'OFF' },
      }),
    ).toEqual([]);
    // A lax default may be tightened or restated, never loosened below the built-in minimum.
    expect(weakenedPaths(BUILT_IN_POLICY_DEFAULTS, { review: { minApprovals: 1 } })).toEqual([]);
    expect(weakenedPaths(BUILT_IN_POLICY_DEFAULTS, { review: { minApprovals: 0 } })).toEqual([
      'review.minApprovals',
    ]);
  });

  it('lets a publisher-may-contribute default be tightened but not the reverse', () => {
    const lax: PolicyDefaults = {
      ...STRICT,
      review: {
        ...STRICT.review,
        publisherMayBeContributor: true,
        requireIndependentReviewer: false,
      },
    };
    expect(
      weakenedPaths(lax, {
        review: { publisherMayBeContributor: false, requireIndependentReviewer: true },
      }),
    ).toEqual([]);
    expect(weakenedPaths(lax, { review: { publisherMayBeContributor: true } })).toEqual([]);
  });
});

describe('effectivePolicies', () => {
  it('layers the overrides on the defaults and inherits the rest', () => {
    const effective = effectivePolicies(STRICT, {
      review: { minApprovals: 4 },
      gates: { sourceDrift: 'BLOCK', tests: { minimumTests: 8 } },
    });
    expect(effective.review).toEqual({ ...STRICT.review, minApprovals: 4 });
    expect(effective.gates).toEqual({
      sourceDrift: 'BLOCK',
      tests: { ...STRICT.gates.tests, minimumTests: 8 },
    });
    expect(effectivePolicies(STRICT, {})).toEqual(STRICT);
  });
});
