import {
  GetDecisionExplanationParams,
  PermissionFilteredExplanation,
} from '@procedureos/contracts';
import type { ExecutionFacts, Instant, TenantId, Tx } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import type { DecisionRecordReader } from '../../ports/decision-record-reader.port.js';
import type { ExplanationService } from '../../explain/explanation.service.js';

export type DecisionExplanationDeps = {
  readonly explanations: Pick<ExplanationService, 'getDecisionExplanation'>;
  /** S10's decision records (IF-29); it answers `null` for a decision the caller cannot see. */
  readonly decisions: Pick<DecisionRecordReader, 'getDecision'>;
  /**
   * S10's run facts (owners, participants), so a participant-scoped `execution.read` grant is
   * judged against the decision's own run. Without it the run register stands in, and only a
   * tenant-wide grant admits the query.
   */
  readonly runs?: {
    executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null>;
  };
};

/** Decisions are read through the run register; the service narrows to the decision's own run. */
const REGISTER_ID = 'register';
const registerFacts: ExecutionFacts = {
  runId: REGISTER_ID,
  procedureId: REGISTER_ID,
  versionId: REGISTER_ID,
  requesterAccountId: '',
  initiatorAccountId: '',
  ownerAccountIds: [],
  participantAccountIds: [],
  procedureOwnerAccountIds: [],
  policies: {},
};

const executionResource = (execution: ExecutionFacts, loadedAt: Instant): ResolvedResource => ({
  ref: { kind: 'EXECUTION', id: execution.runId },
  facts: { kind: 'EXECUTION', execution, loadedAt, loadedBy: 'context' },
});

/**
 * `getDecisionExplanation` (S05 design §5.8, IF-18, CDR-014; T05-030): obligation, rule with its
 * clause anchor, facts and coverage, re-checked as the current viewer. The kernel admits a caller
 * who holds `execution.read` and whose tenant has the decision (an unknown or invisible decision
 * is `NOT_FOUND` here, as is a caller without the permission); `ExplanationService` then checks
 * the decision's own run or qualification scope and the viewer's access to every source and
 * object, so the payload is permission-filtered per call (CPR-04).
 */
export function getDecisionExplanationQuery(deps: DecisionExplanationDeps) {
  return defineQuery({
    name: 'getDecisionExplanation',
    params: GetDecisionExplanationParams,
    kind: 'GET',
    result: PermissionFilteredExplanation,
    permission: 'execution.read',
    readPermission: 'execution.read',

    async resource(tx, params, ctx) {
      const decision = await deps.decisions.getDecision(ctx, params.decisionId, tx);
      if (decision === null) return null;
      const facts =
        decision.subject.kind === 'EXECUTION' && deps.runs !== undefined
          ? await deps.runs.executionFacts(tx, ctx.tenantId, decision.subject.id)
          : registerFacts;
      return facts === null ? null : executionResource(facts, ctx.receivedAt);
    },

    handler: ({ trusted, tx }, params) =>
      deps.explanations.getDecisionExplanation(trusted, params.decisionId, tx),
  });
}
