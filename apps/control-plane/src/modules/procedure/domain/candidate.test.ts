import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hashCandidate } from './candidate.js';
import type { CandidateContent } from './candidate.js';

const H = (n: number) => `sha256:${String(n).repeat(64)}`;
const base: CandidateContent = {
  procedureKey: 'a.b',
  semver: '1.0.0',
  pdlHash: H(1),
  irHash: H(2),
  irSchemaVersion: '1',
  compilerVersion: '1.0.0',
  compilerOptionsHash: H(3),
  releaseNotes: 'notes',
  effectiveFromMode: 'AT_PUBLICATION',
  requestedEffectiveFrom: null,
  effectiveUntil: null,
  applicabilityHash: H(4),
  baseVersionId: null,
  changeReviewId: null,
  reviewPolicy: { minApprovals: 1, requireIndependentReviewer: true },
  gatePolicy: { tests: { minimumTests: 0 } },
  contributors: ['u-1', 'u-2', 'u-3'],
};

describe('hashCandidate', () => {
  it('ignores the order of contributors and of policy keys', () => {
    const shuffled = {
      ...base,
      contributors: ['u-3', 'u-1', 'u-2'],
      reviewPolicy: { requireIndependentReviewer: true, minApprovals: 1 },
    };
    expect(hashCandidate(shuffled)).toBe(hashCandidate(base));
  });

  it('changes with any content field', () => {
    const original = hashCandidate(base);
    const changed: Partial<CandidateContent>[] = [
      { semver: '1.0.1' },
      { pdlHash: H(9) },
      { irHash: H(9) },
      { releaseNotes: 'other' },
      { effectiveUntil: '2030-01-01T00:00:00.000Z' },
      { applicabilityHash: H(9) },
      { contributors: ['u-1'] },
      { reviewPolicy: { minApprovals: 2 } },
    ];
    for (const change of changed) expect(hashCandidate({ ...base, ...change })).not.toBe(original);
  });

  it('is deterministic over any permutation of contributors', () => {
    const expected = hashCandidate(base);
    fc.assert(
      fc.property(fc.shuffledSubarray([...base.contributors], { minLength: 3 }), (contributors) => {
        expect(hashCandidate({ ...base, contributors })).toBe(expected);
      }),
    );
  });
});
