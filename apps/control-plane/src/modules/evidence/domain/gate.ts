import { sha256Canonical } from '@procedureos/contracts';
import type {
  EvidenceAcceptance,
  EvidenceContractDefinitionV1,
  EvidenceRecordKind,
  EvidenceVerificationMethod,
  ObligationStatus,
} from '@procedureos/contracts';

/**
 * The EvidenceGate algorithm (S12 design §5.4, T12-018), pure: rows and a time in, a verdict out.
 * Reads no clock; `atMs` is the evaluation time the caller records, so a replay with the same rows
 * and the same `atMs` gives the same answer (P2). Acceptance is never inferred: an evidence
 * version counts only when its latest assessment says ACCEPTED, by a method the contract accepts,
 * for the obligation's current scope and contract, and still within its freshness window.
 */

/** Scope hash recorded for runs that pin no qualification scope; both sides use it. */
export const NO_SCOPE_HASH = sha256Canonical({ scope: null });
export const scopeHashOf = (scope: { readonly scopeHash: string } | undefined | null): string =>
  scope?.scopeHash ?? NO_SCOPE_HASH;

export type GateRecord = {
  readonly id: string;
  readonly lineageId: string;
  readonly versionNo: number;
  readonly recordKind: EvidenceRecordKind;
  readonly contractRef: string;
};

export type GateAssessment = {
  readonly id: string;
  readonly acceptance: EvidenceAcceptance;
  readonly verificationMethod: EvidenceVerificationMethod;
  readonly scopeHash: string;
  /** UTC ms the assessment stops being fresh; `null` when it never does. */
  readonly freshnessValidUntilMs: number | null;
  readonly decisionId: string;
  readonly obligationRevision: number;
  readonly assessedAtMs: number;
  /** Who assessed it, for contracts that need distinct reviewers. */
  readonly assessorAccountId: string | null;
};

/** The head (latest version) of one lineage and that version's latest assessment. */
export type GateHead = { readonly record: GateRecord; readonly assessment: GateAssessment | null };

export type GateObligation = {
  readonly evidenceContractRef: string | undefined;
  readonly scopeHash: string;
  readonly status: ObligationStatus;
};

export type GateVerdict = {
  readonly satisfied: boolean;
  readonly blockReason?:
    'EVIDENCE_MISSING' | 'EVIDENCE_NOT_ACCEPTED' | 'OBLIGATION_REQUIRES_REVIEW';
  readonly notRequired: boolean;
  readonly reasonCodes: readonly string[];
  readonly accepted: readonly {
    readonly record: GateRecord;
    readonly assessment: GateAssessment;
  }[];
  readonly pending: readonly GateHead[];
  /** Earliest `freshnessValidUntilMs` among the accepted evidence. */
  readonly earliestExpiryMs: number | null;
};

const byLineage = (a: GateHead, b: GateHead) =>
  a.record.lineageId < b.record.lineageId ? -1 : a.record.lineageId > b.record.lineageId ? 1 : 0;

const sorted = (codes: Iterable<string>): string[] => [...new Set(codes)].sort();

export function evaluateGate(
  heads: readonly GateHead[],
  contract: EvidenceContractDefinitionV1 | null,
  obligation: GateObligation,
  atMs: number,
): GateVerdict {
  const none = { accepted: [], pending: [], earliestExpiryMs: null } as const;
  if (obligation.evidenceContractRef === undefined) {
    return { satisfied: true, notRequired: true, reasonCodes: ['NOT_EVIDENCE_BOUND'], ...none };
  }
  // Fail closed: an obligation naming a contract nobody registered can never be satisfied.
  if (contract === null) {
    return {
      satisfied: false,
      notRequired: false,
      blockReason: 'EVIDENCE_MISSING',
      reasonCodes: ['CONTRACT_NOT_REGISTERED'],
      ...none,
    };
  }
  // A lineage whose latest version is a withdrawal has no evidence, whatever came before.
  const live = [...heads].filter((h) => h.record.recordKind !== 'WITHDRAWAL').sort(byLineage);
  if (live.length === 0) {
    return {
      satisfied: false,
      notRequired: false,
      blockReason:
        obligation.status === 'REQUIRES_REVIEW' ? 'OBLIGATION_REQUIRES_REVIEW' : 'EVIDENCE_MISSING',
      reasonCodes: ['NO_EVIDENCE'],
      ...none,
    };
  }
  const reasons = new Set<string>();
  const ok: { record: GateRecord; assessment: GateAssessment }[] = [];
  const pending: GateHead[] = [];
  for (const head of live) {
    const { record, assessment: a } = head;
    if (a === null) {
      reasons.add('ACCEPTANCE_PENDING');
      pending.push(head);
    } else if (a.acceptance !== 'ACCEPTED') {
      reasons.add(`ACCEPTANCE_${a.acceptance}`);
      if (a.acceptance === 'PENDING') pending.push(head);
    } else if (!contract.verification.acceptableMethods.includes(a.verificationMethod)) {
      reasons.add('METHOD_NOT_ACCEPTABLE'); // DCA-05: hash-only or unverified never satisfies
    } else if (a.scopeHash !== obligation.scopeHash) {
      reasons.add('SCOPE_CHANGED');
    } else if (record.contractRef !== obligation.evidenceContractRef) {
      reasons.add('CONTRACT_MISMATCH');
    } else if (a.freshnessValidUntilMs !== null && a.freshnessValidUntilMs <= atMs) {
      reasons.add('EXPIRED');
    } else {
      ok.push({ record, assessment: a });
    }
  }
  const lineages = new Set(ok.map((o) => o.record.lineageId));
  const reviewers = new Set(
    ok.map((o) => o.assessment.assessorAccountId).filter((r) => r !== null),
  );
  const needLineages = contract.minAccepted;
  const needReviewers = contract.verification.reviewerAuthority?.minAcceptances ?? 1;
  const enough =
    lineages.size >= needLineages && (needReviewers <= 1 || reviewers.size >= needReviewers);
  if (enough) {
    const expiries = ok
      .map((o) => o.assessment.freshnessValidUntilMs)
      .filter((v): v is number => v !== null);
    return {
      satisfied: true,
      notRequired: false,
      reasonCodes: [],
      accepted: ok,
      pending,
      earliestExpiryMs: expiries.length === 0 ? null : Math.min(...expiries),
    };
  }
  if (ok.length > 0) reasons.add('INSUFFICIENT_ACCEPTED');
  return {
    satisfied: false,
    notRequired: false,
    blockReason:
      obligation.status === 'REQUIRES_REVIEW'
        ? 'OBLIGATION_REQUIRES_REVIEW'
        : 'EVIDENCE_NOT_ACCEPTED',
    reasonCodes: sorted(reasons),
    accepted: [],
    pending,
    earliestExpiryMs: null,
  };
}
