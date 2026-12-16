import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { independenceOf, isCounted, policyProgress } from './review.js';

describe('review counting', () => {
  it('marks a contributor as CONTRIBUTOR and counts only approvals', () => {
    expect(independenceOf('a', ['a', 'b'])).toBe('CONTRIBUTOR');
    expect(independenceOf('c', ['a', 'b'])).toBe('INDEPENDENT');
    const strict = { requireIndependentReviewer: true };
    const lax = { requireIndependentReviewer: false };
    expect(isCounted('APPROVE', 'INDEPENDENT', strict)).toBe(true);
    expect(isCounted('APPROVE', 'CONTRIBUTOR', strict)).toBe(false);
    expect(isCounted('APPROVE', 'CONTRIBUTOR', lax)).toBe(true);
    expect(isCounted('REJECT', 'INDEPENDENT', lax)).toBe(false);
    expect(isCounted('REQUEST_CHANGES', 'INDEPENDENT', lax)).toBe(false);
  });

  it('needs the minimum and every required role key among counting reviewers', () => {
    const policy = { minApprovals: 2, requiredReviewerRoleKeys: ['quality-lead'] };
    const none = policyProgress(policy, []);
    expect(none).toMatchObject({ counted: 0, required: 2, satisfied: false });
    const noRole = policyProgress(policy, [
      { counted: true, reviewerRoleKeys: [] },
      { counted: true, reviewerRoleKeys: [] },
    ]);
    expect(noRole).toMatchObject({ satisfied: false, missingRoleKeys: ['quality-lead'] });
    const ok = policyProgress(policy, [
      { counted: true, reviewerRoleKeys: ['quality-lead'] },
      { counted: true, reviewerRoleKeys: [] },
      { counted: false, reviewerRoleKeys: [] },
    ]);
    expect(ok).toMatchObject({ counted: 2, satisfied: true, missingRoleKeys: [] });
    const uncountedRole = policyProgress(policy, [
      { counted: false, reviewerRoleKeys: ['quality-lead'] },
      { counted: true, reviewerRoleKeys: [] },
      { counted: true, reviewerRoleKeys: [] },
    ]);
    expect(uncountedRole.satisfied).toBe(false);
  });

  it('never counts more than the counted approvals', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { maxLength: 12 }),
        fc.integer({ min: 1, max: 10 }),
        (flags, min) => {
          const progress = policyProgress(
            { minApprovals: min, requiredReviewerRoleKeys: [] },
            flags.map((counted) => ({ counted, reviewerRoleKeys: [] })),
          );
          expect(progress.counted).toBe(flags.filter(Boolean).length);
          expect(progress.satisfied).toBe(progress.counted >= min);
        },
      ),
    );
  });
});
