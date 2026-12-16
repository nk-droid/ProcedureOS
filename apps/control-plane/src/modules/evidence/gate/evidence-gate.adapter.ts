import { formatInstant } from '@procedureos/contracts';
import type {
  EvidenceGate,
  EvidenceGateResult,
  ExecutionObligationView,
  Instant,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { evaluateGate, scopeHashOf } from '../domain/gate.js';
import type { GateVerdict } from '../domain/gate.js';
import { reasonLabelKey } from '../domain/labels.js';
import type { EvidenceRepository } from '../repo/evidence.repo.js';

/**
 * Evaluates one obligation against stored evidence: at most three queries (the contract, the
 * lineage heads, their latest assessments), then the pure {@link evaluateGate}. `tenantId` is
 * `null` when the caller holds only a transaction (the S10 port), which RLS keeps to one tenant.
 */
export async function evaluateObligationGate(
  repo: EvidenceRepository,
  tx: Tx,
  tenantId: TenantId | null,
  obligation: ExecutionObligationView,
  at: Instant,
): Promise<{ verdict: GateVerdict; contractVersion?: string }> {
  const ref = obligation.evidenceContractRef;
  const contract = ref === undefined ? null : await repo.findContract(tx, tenantId, ref);
  const heads =
    ref === undefined || contract === null
      ? []
      : await repo.gateHeads(tx, tenantId, obligation.obligationId);
  const verdict = evaluateGate(
    heads,
    contract?.definition ?? null,
    {
      evidenceContractRef: ref,
      scopeHash: scopeHashOf(obligation.scope),
      status: obligation.status,
    },
    Date.parse(at),
  );
  const version = ref === undefined ? undefined : /@(.+)$/.exec(ref)?.[1];
  return { verdict, ...(version === undefined ? {} : { contractVersion: version }) };
}

/** Maps the pure verdict onto S10's `EvidenceGateResult` (IF-32). */
export function toEvidenceGateResult(
  obligation: ExecutionObligationView,
  verdict: GateVerdict,
  at: Instant,
  contractVersion?: string,
): EvidenceGateResult {
  return {
    obligationId: obligation.obligationId,
    outcome: verdict.notRequired
      ? 'NOT_REQUIRED'
      : verdict.satisfied
        ? 'SATISFIED'
        : 'NOT_SATISFIED',
    ...(verdict.blockReason === undefined ? {} : { blockReason: verdict.blockReason }),
    ...(verdict.satisfied || verdict.blockReason === 'OBLIGATION_REQUIRES_REVIEW'
      ? {}
      : { errorCode: 'EVIDENCE_NOT_ACCEPTED' as const }),
    accepted: verdict.accepted.map(({ record, assessment }) => ({
      evidenceRecordId: record.id,
      evidenceVersion: record.versionNo,
      assessmentId: assessment.id,
      verificationMethod: assessment.verificationMethod,
      acceptedAt: formatInstant(new Date(assessment.assessedAtMs)),
      decisionId: assessment.decisionId as ExecutionObligationView['decisionId'],
      obligationRevision: assessment.obligationRevision,
    })),
    pending: verdict.pending.map(({ record, assessment }) => ({
      evidenceRecordId: record.id,
      ...(assessment === null ? {} : { assessmentId: assessment.id }),
      acceptance: assessment?.acceptance ?? 'PENDING',
    })),
    ...(contractVersion === undefined ? {} : { contractVersion }),
    evaluatedAt: at,
    reasons: verdict.reasonCodes.map((code) => ({ code, messageKey: reasonLabelKey(code) })),
  };
}

/**
 * The S12 side of IF-32. S10 calls it inside its own transaction, with the time it records for
 * the evaluation, so a replay gets the same answer. No network I/O happens here.
 */
export class EvidenceGateAdapter implements EvidenceGate {
  readonly #repo: EvidenceRepository;

  constructor(repo: EvidenceRepository) {
    this.#repo = repo;
  }

  async evaluate(
    tx: Tx,
    obligation: ExecutionObligationView,
    at: Instant,
  ): Promise<EvidenceGateResult> {
    const { verdict, contractVersion } = await evaluateObligationGate(
      this.#repo,
      tx,
      null,
      obligation,
      at,
    );
    return toEvidenceGateResult(obligation, verdict, at, contractVersion);
  }
}
