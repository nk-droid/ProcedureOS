import type { AssignmentPolicy } from '@procedureos/contracts/work';

export type EligibleCandidate = { readonly accountId: string };

export type PlanInput = {
  readonly policy: AssignmentPolicy;
  /** Active principals of the role mapping, SoD-barred ones already removed (S11-DR-038). */
  readonly candidates: readonly EligibleCandidate[];
  readonly requesterAccountId?: string;
  /** Values of the run variables visible to the step, by reference. */
  readonly variables: Readonly<Record<string, unknown>>;
};

/** What activation does for one slot. `NONE` leaves the step for S10 to block. */
export type AssignmentPlan =
  | { readonly kind: 'USER'; readonly accountId: string }
  | { readonly kind: 'POOL'; readonly candidateCount: number }
  | { readonly kind: 'NONE'; readonly reason: string };

/** The final segment of a reference such as `inputs.owner`. */
const lastSegment = (ref: string) => ref.slice(ref.lastIndexOf('.') + 1);

const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;

/**
 * Pure assignment planning (S11 design §5.1 A1/A2): a role pool opens to its eligible members, or
 * goes straight to the one member when the policy auto-assigns a single member; a requester or
 * variable policy names one account. No candidates, no requester or a bad variable is `NONE`.
 */
export function planAssignment(input: PlanInput): AssignmentPlan {
  const { policy } = input;
  if (policy.kind === 'REQUESTER') {
    return input.requesterAccountId === undefined
      ? { kind: 'NONE', reason: 'NO_REQUESTER' }
      : { kind: 'USER', accountId: input.requesterAccountId };
  }
  if (policy.kind === 'VARIABLE') {
    const value = input.variables[policy.variable] ?? input.variables[lastSegment(policy.variable)];
    return typeof value === 'string' && ACCOUNT.test(value)
      ? { kind: 'USER', accountId: value }
      : { kind: 'NONE', reason: 'VARIABLE_NOT_AN_ACCOUNT' };
  }
  const [only, ...rest] = input.candidates;
  if (only === undefined) return { kind: 'NONE', reason: 'NO_ELIGIBLE_MEMBER' };
  if (rest.length === 0 && policy.autoAssignSingleMember === true) {
    return { kind: 'USER', accountId: only.accountId };
  }
  return { kind: 'POOL', candidateCount: input.candidates.length };
}
