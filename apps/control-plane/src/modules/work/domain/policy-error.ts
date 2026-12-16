/**
 * The IR adapter met a shape it does not understand (S11-DR-002). Pure; the gateway turns it into
 * `DEPENDENCY_UNAVAILABLE` so S10 blocks the step instead of guessing.
 */
export class HumanPolicyError extends Error {
  readonly reason: string;

  constructor(reason: string, detail?: string) {
    super(detail === undefined ? reason : `${reason}: ${detail}`);
    this.name = 'HumanPolicyError';
    this.reason = reason;
  }
}
