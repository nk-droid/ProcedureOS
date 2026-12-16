import type {
  EvidenceGate,
  EvidenceGateResult,
  ExecutionObligationView,
  Instant,
  Tx,
} from '@procedureos/contracts';
import { at as suiteTime } from '../contract/harness.js';

type StoredEvidence = {
  readonly evidenceRecordId: string;
  readonly accepted: boolean;
  readonly obligation: ExecutionObligationView;
};

/**
 * In-memory `EvidenceGate` (IF-32) for S10 tests until S12 ships: accepted evidence satisfies the
 * obligation, pending evidence is `EVIDENCE_NOT_ACCEPTED`, none is `EVIDENCE_MISSING`, and an
 * obligation in `REQUIRES_REVIEW` is never satisfied. Passes `EVIDENCE_GATE_CASES`.
 */
export class InMemoryEvidenceGate implements EvidenceGate {
  private readonly evidence: StoredEvidence[] = [];

  acceptEvidence(obligation: ExecutionObligationView): Promise<void> {
    return this.record(obligation, true);
  }

  submitEvidence(obligation: ExecutionObligationView): Promise<void> {
    return this.record(obligation, false);
  }

  private record(obligation: ExecutionObligationView, accepted: boolean): Promise<void> {
    const evidenceRecordId = `evidence-${String(this.evidence.length + 1)}`;
    this.evidence.push({ evidenceRecordId, accepted, obligation });
    return Promise.resolve();
  }

  evaluate(_tx: Tx, obligation: ExecutionObligationView, at: Instant): Promise<EvidenceGateResult> {
    const base = { obligationId: obligation.obligationId, evaluatedAt: at, reasons: [] };
    if (obligation.evidenceContractRef === undefined) {
      return Promise.resolve({ ...base, outcome: 'NOT_REQUIRED', accepted: [], pending: [] });
    }
    const mine = this.evidence.filter((e) => e.obligation.obligationId === obligation.obligationId);
    const accepted = mine
      .filter((e) => e.accepted)
      .map((e) => ({
        evidenceRecordId: e.evidenceRecordId,
        evidenceVersion: 1,
        assessmentId: `assessment-${e.evidenceRecordId}`,
        verificationMethod: 'HUMAN_ATTESTED' as const,
        acceptedAt: suiteTime(-60),
        decisionId: e.obligation.decisionId,
        obligationRevision: e.obligation.obligationRevision,
      }));
    const pending = mine
      .filter((e) => !e.accepted)
      .map((e) => ({ evidenceRecordId: e.evidenceRecordId, acceptance: 'PENDING' as const }));
    const blockReason =
      obligation.status === 'REQUIRES_REVIEW'
        ? 'OBLIGATION_REQUIRES_REVIEW'
        : accepted.length > 0
          ? undefined
          : pending.length > 0
            ? 'EVIDENCE_NOT_ACCEPTED'
            : 'EVIDENCE_MISSING';
    if (blockReason === undefined) {
      return Promise.resolve({ ...base, outcome: 'SATISFIED', accepted, pending });
    }
    return Promise.resolve({
      ...base,
      outcome: 'NOT_SATISFIED',
      blockReason,
      accepted,
      pending,
      reasons: [{ code: blockReason, messageKey: `pos.evidence.${blockReason.toLowerCase()}` }],
    });
  }
}
