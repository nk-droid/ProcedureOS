import type { GateResult, TrustedContext } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import type { AuthorizationPort } from '../../ports/authorization.js';

/**
 * The publisher-contributor gate (`GATE_SOD_PUBLISHER_CONTRIBUTOR`, S09-DR-023, INV-04, T09-015).
 * The local rule applies the review policy (`publisherMayBeContributor`) and is always evaluated;
 * IF-09 adds the tenant's own SoD rules (`AUTHOR_SELF_PUBLISH`). Either one failing fails the
 * gate. When IF-09 cannot answer the gate fails closed with `DEPENDENCY_UNAVAILABLE`: an unknown
 * answer is never an allow.
 */
export const SOD_GATE = 'GATE_SOD_PUBLISHER_CONTRIBUTOR';

export type SodGateInput = {
  readonly ctx: TrustedContext;
  readonly authorization: AuthorizationPort | undefined;
  readonly versionId: string;
  readonly publisherAccountId: string;
  /** Every contributor to the candidate: authors, editors and the submitter. */
  readonly contributors: readonly string[];
  /** The recorded review decisions, for IF-09's independent-approval count. */
  readonly reviews?: readonly { readonly reviewerAccountId: string; readonly outcome: string }[];
  readonly publisherMayBeContributor: boolean;
};

export type SodGateOutcome = {
  readonly result: GateResult;
  /** `SOD_VIOLATION` when IF-09 refused the publication; `PUBLICATION_BLOCKED` otherwise. */
  readonly blockedBy: 'LOCAL_POLICY' | 'IF09' | undefined;
};

export async function evaluateSodGate(input: SodGateInput): Promise<SodGateOutcome> {
  const { ctx, authorization, publisherAccountId } = input;
  const contributes = input.contributors.includes(publisherAccountId);
  const local = contributes && !input.publisherMayBeContributor;

  let remote: boolean | undefined;
  try {
    if (authorization === undefined) throw new Error('IF-09 is not wired');
    const decision = await authorization.evaluateSod(ctx, {
      rule: 'AUTHOR_SELF_PUBLISH',
      actor: publisherAccountId,
      subject: {
        kind: 'PROCEDURE_VERSION',
        versionId: input.versionId,
        permission: 'procedure.publish',
        draftAuthorAccountIds: input.contributors,
        reviews: input.reviews ?? [],
      },
    });
    remote = !decision.allowed;
  } catch {
    throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'SOD_EVALUATION_UNAVAILABLE' });
  }

  const failed = local || remote;
  return {
    result: {
      gate: SOD_GATE,
      status: failed ? 'FAIL' : 'PASS',
      details: { publisherIsContributor: contributes, localPolicy: !local, if09: !remote },
      evaluatedAt: ctx.receivedAt,
    },
    blockedBy: remote ? 'IF09' : local ? 'LOCAL_POLICY' : undefined,
  };
}
