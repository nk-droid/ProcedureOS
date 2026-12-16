import type { ReviewPolicy } from '@procedureos/contracts';

/*
 * Review counting (S09 design §5.4, T09-014; S09-DR-023..027). Pure: what counts as an approval and
 * when a candidate has enough of them.
 */

export type Independence = 'INDEPENDENT' | 'CONTRIBUTOR';
export type Outcome = 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';

export const independenceOf = (
  reviewerAccountId: string,
  contributorAccountIds: readonly string[],
): Independence =>
  contributorAccountIds.includes(reviewerAccountId) ? 'CONTRIBUTOR' : 'INDEPENDENT';

/** Only an approval counts, and a contributor's does when the policy does not ask for independence. */
export const isCounted = (
  outcome: Outcome,
  independence: Independence,
  policy: Pick<ReviewPolicy, 'requireIndependentReviewer'>,
): boolean =>
  outcome === 'APPROVE' && (independence === 'INDEPENDENT' || !policy.requireIndependentReviewer);

export type CountedApproval = {
  readonly counted: boolean;
  readonly reviewerRoleKeys: readonly string[];
};

export type PolicyProgress = {
  readonly counted: number;
  readonly required: number;
  readonly missingRoleKeys: string[];
  readonly satisfied: boolean;
};

/** Enough counted approvals, and every required role key held by one of the counting reviewers. */
export function policyProgress(
  policy: Pick<ReviewPolicy, 'minApprovals' | 'requiredReviewerRoleKeys'>,
  approvals: readonly CountedApproval[],
): PolicyProgress {
  const counting = approvals.filter((a) => a.counted);
  const missingRoleKeys = policy.requiredReviewerRoleKeys.filter(
    (key) => !counting.some((a) => a.reviewerRoleKeys.includes(key)),
  );
  return {
    counted: counting.length,
    required: policy.minApprovals,
    missingRoleKeys,
    satisfied: counting.length >= policy.minApprovals && missingRoleKeys.length === 0,
  };
}
