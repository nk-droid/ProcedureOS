import type {
  PrefixedId,
  RunObligationStatus,
  RunObligationsReport,
  RuntimeObligationReader,
  Tx,
} from '@procedureos/contracts';
import { missingPrerequisites } from '@procedureos/runtime-core';
import type { ExecObligation } from '@procedureos/runtime-core';
import type { RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeIrCache } from './ir-cache.js';

const statusOf = (o: ExecObligation): RunObligationStatus => ({
  obligationId: o.obligationId,
  key: o.key,
  lifecycle: o.lifecycle,
  status: o.status,
  ...(o.nodeId === null ? {} : { nodeId: o.nodeId }),
  ...(o.evidenceContractRef === null ? {} : { evidenceContractRef: o.evidenceContractRef }),
  ...(o.approvalRoleKey === null ? {} : { approvalRoleKey: o.approvalRoleKey }),
});

const byKey = (a: RunObligationStatus, b: RunObligationStatus) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

/**
 * The obligation read port for S13 (SEQ-07): the obligations the current decision activates, and
 * the open gates the qualification decision step waits for, computed by the same rule the reducer
 * and `assertControlledAction` reject with (`missingPrerequisites`).
 */
export class RuntimeObligationReport implements RuntimeObligationReader {
  readonly #repo: RuntimeStateRepository;
  readonly #irs: RuntimeIrCache;

  constructor(repo: RuntimeStateRepository, irs: RuntimeIrCache) {
    this.#repo = repo;
    this.#irs = irs;
  }

  async getRunObligations(tx: Tx, runId: PrefixedId<'run'>): Promise<RunObligationsReport | null> {
    const loaded = await this.#repo.findState(tx, runId);
    if (loaded === null) return null;
    const { run, obligations, steps } = loaded.state;
    const pinned = await this.#irs.load(tx, run.procedureVersionId, run.artifactHash);
    const node = pinned.ir.nodes.find((n) => n.controlledAction === 'QUALIFICATION_DECISION');
    const step =
      node === undefined
        ? undefined
        : steps.filter((s) => s.nodeId === node.id).sort((a, b) => b.attempt - a.attempt)[0];
    const applicable = obligations.filter(
      (o) => o.activationState === 'ACTIVATED_BY_CURRENT_DECISION',
    );
    return {
      runId: run.runId,
      ...(run.currentDecisionId === null ? {} : { decisionId: run.currentDecisionId }),
      decisionRevision: run.revisions.decision,
      obligationRevision: run.revisions.obligation,
      obligations: applicable.map(statusOf).sort(byKey),
      ...(node === undefined || step === undefined
        ? {}
        : { qualificationStep: { stepId: step.stepId, nodeId: node.id, state: step.state } }),
      missingForQualification:
        node === undefined ? [] : missingPrerequisites(pinned.ir, obligations, node).map(statusOf),
    };
  }
}
