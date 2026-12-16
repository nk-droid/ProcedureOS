import { sha256Canonical } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';

/**
 * The candidate hash (S09 design §3.4, T09-013): the identity of what reviewers approve and the
 * publisher publishes. Everything that makes the release what it is goes in; presentational and
 * lifecycle fields (state, timestamps, reviews) stay out, so a review binds to the content and
 * re-submitting identical content gives the same hash. `sha256(JCS(...))`, so key order never
 * matters.
 */
export type CandidateContent = {
  readonly procedureKey: string;
  readonly semver: string;
  readonly pdlHash: string;
  readonly irHash: string;
  readonly irSchemaVersion: string;
  readonly compilerVersion: string;
  readonly compilerOptionsHash: string;
  readonly releaseNotes: string;
  readonly effectiveFromMode: 'AT_PUBLICATION' | 'FIXED';
  readonly requestedEffectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly applicabilityHash: string;
  readonly baseVersionId: string | null;
  readonly changeReviewId: string | null;
  readonly reviewPolicy: unknown;
  readonly gatePolicy: unknown;
  readonly contributors: readonly string[];
};

export function hashCandidate(content: CandidateContent): Sha256 {
  return sha256Canonical({
    candidateVersion: '1',
    ...content,
    // The set of contributors, not the order they first saved in.
    contributors: [...content.contributors].sort(),
  });
}
