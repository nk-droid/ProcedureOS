import { qualificationReasonMessageKey } from '@procedureos/contracts';
import type {
  ConditionHandoff,
  DispositionCheck,
  DispositionDerivation,
  DispositionInput,
  DispositionRequest,
  QualificationCheckCode,
  QualificationReasonCode,
  StoredDecision,
} from '@procedureos/contracts';
import { checkDisposition } from '../disposition/check-disposition.js';

/*
 * `QualificationGateway` semantics (T13-016, S13-DR-033). S13 writes the record, then S10 asks
 * the gateway, in the same transaction, whether the decision step may complete with it. The answer
 * re-runs `checkDisposition` on the very input the command checked, with the route, permitted
 * dispositions, revisions and holds S10 cleared, so the command and the gateway agree. The record
 * itself is now the scope's current record, so the conflict step sees no other current record.
 */

type Denial = NonNullable<DispositionCheck['code']>;

/** `checkDisposition` codes → the four codes S10's port knows (fail closed). */
const GATEWAY_CODES: Partial<Record<QualificationCheckCode, Denial>> = {
  SCOPE_AMBIGUOUS: 'SCOPE_AMBIGUOUS',
  DECISION_SUPERSEDED: 'CONFLICT_STALE_REVISION',
  CONFLICT_STALE_REVISION: 'CONFLICT_STALE_REVISION',
  ADAPTER_CAPABILITY_INSUFFICIENT: 'ADAPTER_CAPABILITY_INSUFFICIENT',
};

const reason = (code: QualificationReasonCode) => ({
  code,
  messageKey: qualificationReasonMessageKey(code),
});

/** The condition hand-offs S10 records on the run's `QUALIFICATION_CONDITION` obligations. */
export function conditionHandoffs(derived: DispositionDerivation): ConditionHandoff[] {
  return derived.restrictions.flatMap((r) => {
    const c = r.condition;
    if (c === null) return [];
    const linkedCaseRef =
      c.followUp.capaLinkId ??
      (c.followUp.jiraIssueId === undefined ? null : `jira-issue:${c.followUp.jiraIssueId}`);
    if (linkedCaseRef === null) return [];
    const ownerRef =
      r.owner.type === 'USER' ? `user:${r.owner.accountId}` : `job:${r.owner.jobKey}`;
    return [
      {
        obligationKey: c.obligationKey,
        linkedCaseRef,
        ownerRef,
        dueAt: c.dueAt,
        breachPolicyRef: c.breachPolicy,
      },
    ];
  });
}

/** The stored input as S10 cleared the decision now. */
function overlay(input: DispositionInput, req: DispositionRequest): DispositionInput {
  return {
    ...input,
    decision: {
      ...input.decision,
      route: req.route,
      permittedDispositions: [...req.permittedDispositions],
      decisionRevision: req.decisionRevision,
      obligationRevision: req.obligationRevision,
    },
    activeHoldIds: [...req.holdsChecked.activeHoldIds],
    current: null,
    supersedesRecordId: null,
  };
}

export function revalidate(
  stored: StoredDecision | null,
  req: DispositionRequest,
): DispositionCheck {
  const mode = stored?.input.policy.authority.mode ?? 'INTERNAL_RECORD';
  const base = {
    authorityMode: mode,
    externalApplication: {
      required: mode === 'EXTERNAL_SYSTEM',
      status: mode === 'EXTERNAL_SYSTEM' ? ('PENDING' as const) : ('NOT_APPLICABLE' as const),
    },
    restrictionCount: 0,
    conditionHandoffs: [],
  };
  const deny = (code: Denial, ...reasons: QualificationReasonCode[]): DispositionCheck => ({
    ...base,
    allowed: false,
    code,
    reasons: reasons.map(reason),
    ...(stored === null ? {} : { qualificationRecordId: stored.record.recordId }),
  });
  if (stored === null) return deny('DISPOSITION_NOT_PERMITTED', 'RECORD_NOT_OPEN');
  const record = stored.record;
  if (req.requestedDisposition !== record.disposition) {
    return deny('DISPOSITION_NOT_PERMITTED', 'DISPOSITION_MISMATCH');
  }
  if (
    req.runId !== record.runId ||
    req.decisionId !== record.decisionId ||
    req.decisionRevision !== record.decisionRevision ||
    req.obligationRevision !== record.obligationRevision
  ) {
    return deny('CONFLICT_STALE_REVISION', 'DECISION_REVISION_CHANGED');
  }
  if (req.scopeVersionId !== record.scopeVersionId || req.scopeHash !== record.scopeHash) {
    return deny('CONFLICT_STALE_REVISION', 'SCOPE_CHANGED');
  }
  if (!record.isCurrent) return deny('CONFLICT_STALE_REVISION', 'RECORD_NOT_CURRENT');

  const outcome = checkDisposition(overlay(stored.input, req));
  if (!outcome.permitted) {
    return {
      ...deny(GATEWAY_CODES[outcome.code] ?? 'DISPOSITION_NOT_PERMITTED'),
      reasons: outcome.reasons.map(reason),
    };
  }
  const derived = outcome.derived;
  if (
    derived.disposition !== record.disposition ||
    derived.effectiveFrom !== record.effectiveFrom ||
    derived.validUntil !== record.validUntil ||
    derived.restrictions.length !== record.restrictionCount
  ) {
    return deny('CONFLICT_STALE_REVISION', 'DERIVATION_CHANGED');
  }
  return {
    ...base,
    allowed: true,
    reasons: [],
    qualificationRecordId: record.recordId,
    disposition: record.disposition,
    validFrom: derived.effectiveFrom,
    ...(derived.validUntil === null ? {} : { validUntil: derived.validUntil }),
    restrictionCount: derived.restrictions.length,
    conditionHandoffs: conditionHandoffs(derived),
  };
}
