import type { DispositionInput, DispositionRequest, StoredDecision } from '@procedureos/contracts';
import { checkDisposition } from '../../src/domain/disposition/check-disposition.js';
import { AT, id, plusDays } from './qualification.js';

/** Gateway fixtures: the record the command writes for an input and S10's request for it. */
export const RECORD_ID = id('qlr', 1);

/** The record the command writes for a permitted input. */
export function storedFor(input: DispositionInput): StoredDecision {
  const outcome = checkDisposition(input);
  const derived = outcome.permitted ? outcome.derived : null;
  return {
    input,
    record: {
      recordId: RECORD_ID,
      runId: input.decision.runId,
      decisionId: input.decision.decisionId,
      decisionRevision: input.decision.decisionRevision,
      obligationRevision: input.decision.obligationRevision,
      scopeVersionId: input.scope?.scopeVersionId ?? id('qsc', 1),
      scopeHash: input.scope?.scopeHash ?? `sha256:${'1'.repeat(64)}`,
      disposition: input.requestedDisposition,
      isCurrent: true,
      effectiveFrom: derived?.effectiveFrom ?? input.at,
      validUntil: derived?.validUntil ?? plusDays(input.at, 7),
      restrictionCount: derived?.restrictions.length ?? 0,
      authorityMode: input.policy.authority.mode,
    },
  };
}

/** S10's request for the decision step the input describes. */
export function requestFor(
  stored: StoredDecision,
  overrides: Partial<DispositionRequest> = {},
): DispositionRequest {
  const { input, record } = stored;
  return {
    runId: input.decision.runId,
    stepId: id('stp', 1) as DispositionRequest['stepId'],
    qualificationRecordId: record.recordId,
    decisionId: input.decision.decisionId,
    decisionRevision: input.decision.decisionRevision,
    obligationRevision: input.decision.obligationRevision,
    executionRevision: 5,
    scopeVersionId: record.scopeVersionId,
    scopeHash: record.scopeHash,
    route: input.decision.route,
    permittedDispositions: input.decision.permittedDispositions,
    requestedDisposition: record.disposition,
    executionGateObligationIds: [],
    holdsChecked: { at: AT, activeHoldIds: [] },
    principal: { type: 'USER', accountId: input.decider.accountId },
    at: AT,
    ...overrides,
  };
}
