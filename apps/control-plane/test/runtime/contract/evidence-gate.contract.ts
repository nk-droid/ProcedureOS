import type { EvidenceGate, ExecutionObligationView, Tx } from '@procedureos/contracts';
import {
  RUN_ID,
  VERSION_ID,
  assertNoNetworkIo,
  at,
  check,
  checkEqual,
  runPortContract,
  testId,
} from './harness.js';
import type { PortCaseResult, PortContractCase, PortTargetFactory } from './harness.js';

export type EvidenceGateContractTarget = {
  readonly port: EvidenceGate;
  readonly tx: Tx;
  /** Records evidence for `obligation` that S12 has accepted at its current decision revision. */
  acceptEvidence(obligation: ExecutionObligationView): Promise<void>;
  /** Records evidence for `obligation` still awaiting assessment. */
  submitEvidence(obligation: ExecutionObligationView): Promise<void>;
};

/** An active execution-gate obligation with an evidence contract. */
export function obligationView(
  overrides: Partial<ExecutionObligationView> = {},
): ExecutionObligationView {
  return {
    obligationId: testId('obl', 1),
    runId: RUN_ID,
    obligationKey: 'supplierCertificate',
    instanceSeq: 1,
    lifecycle: 'EXECUTION_GATE',
    status: 'ACTIVE',
    evidenceContractRef: 'supplier-certificate@1',
    nodeId: 'collectCertificate',
    stepIds: [testId('stp', 1)],
    decisionId: testId('dec', 1),
    decisionRevision: 1,
    obligationRevision: 1,
    supportingFactsHash: `sha256:${'0'.repeat(64)}`,
    procedureVersionId: VERSION_ID,
    dataOrigin: 'SYNTHETIC',
    ...overrides,
  };
}

const evaluate = (t: EvidenceGateContractTarget, obligation = obligationView()) =>
  t.port.evaluate(t.tx, obligation, at());

const echoes = (result: { obligationId: string; evaluatedAt: string }) => {
  checkEqual(result.obligationId, obligationView().obligationId, 'obligationId');
  checkEqual(result.evaluatedAt, at(), 'evaluatedAt');
};

export const EVIDENCE_GATE_CASES: readonly PortContractCase<EvidenceGateContractTarget>[] = [
  {
    id: 'evidence-gate/missing',
    async run(t) {
      const result = await evaluate(t);
      echoes(result);
      checkEqual(result.outcome, 'NOT_SATISFIED', 'outcome');
      checkEqual(result.blockReason, 'EVIDENCE_MISSING', 'blockReason');
      checkEqual(result.accepted, [], 'accepted');
    },
  },
  {
    id: 'evidence-gate/pending-not-accepted',
    async run(t) {
      await t.submitEvidence(obligationView());
      const result = await evaluate(t);
      echoes(result);
      checkEqual(result.outcome, 'NOT_SATISFIED', 'outcome');
      checkEqual(result.blockReason, 'EVIDENCE_NOT_ACCEPTED', 'blockReason');
      check(result.pending.length > 0, 'pending evidence listed');
    },
  },
  {
    id: 'evidence-gate/accepted',
    async run(t) {
      await t.acceptEvidence(obligationView());
      const result = await evaluate(t);
      echoes(result);
      checkEqual(result.outcome, 'SATISFIED', 'outcome');
      checkEqual(result.blockReason, undefined, 'blockReason');
      const [accepted] = result.accepted;
      check(accepted !== undefined, 'accepted evidence listed');
      checkEqual(accepted.decisionId, obligationView().decisionId, 'accepted.decisionId');
      check(accepted.acceptedAt <= at(), 'accepted no later than the evaluation');
    },
  },
  {
    id: 'evidence-gate/requires-review',
    async run(t) {
      await t.acceptEvidence(obligationView());
      const result = await evaluate(t, obligationView({ status: 'REQUIRES_REVIEW' }));
      checkEqual(result.outcome, 'NOT_SATISFIED', 'outcome');
      checkEqual(result.blockReason, 'OBLIGATION_REQUIRES_REVIEW', 'blockReason');
    },
  },
  {
    id: 'evidence-gate/not-required-without-contract',
    async run(t) {
      const withoutContract = Object.fromEntries(
        Object.entries(obligationView()).filter(([key]) => key !== 'evidenceContractRef'),
      ) as ExecutionObligationView;
      const result = await evaluate(t, withoutContract);
      checkEqual(result.outcome, 'NOT_REQUIRED', 'outcome');
      checkEqual(result.blockReason, undefined, 'blockReason');
    },
  },
  {
    id: 'evidence-gate/no-network-io',
    async run(t) {
      await t.acceptEvidence(obligationView());
      await assertNoNetworkIo(() => evaluate(t));
    },
  },
];

export function runEvidenceGateContract(
  factory: PortTargetFactory<EvidenceGateContractTarget>,
): Promise<PortCaseResult[]> {
  return runPortContract(EVIDENCE_GATE_CASES, factory);
}
