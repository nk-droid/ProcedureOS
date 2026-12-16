import type { DecisionRecordReader, QualificationGateway } from '@procedureos/contracts';
import { QualificationGatewayService } from '../modules/qualification/index.js';
import type { QualificationDecisionSource } from '../modules/qualification/index.js';
import { manufacturingQualificationEngine } from './industry.js';

/**
 * Qualification wiring (S13). `qualificationGateway()` is the `QualificationGateway` S10's
 * runtime composition passes to the decision step (IF-35).
 */
export function qualificationGateway(): QualificationGateway {
  return new QualificationGatewayService(manufacturingQualificationEngine);
}

/** S13's decision reader over S10's `DecisionRecordReader` (IF-18), for when S10 is composed. */
export function qualificationDecisionSource(
  reader: Pick<DecisionRecordReader, 'getDecision' | 'listDecisions'>,
): QualificationDecisionSource {
  return {
    async pinnedVersion(tx, runId) {
      const decisions = await reader.listDecisions(tx, runId as `run_${string}`);
      return decisions[0]?.procedureVersionId ?? null;
    },
    async decision(tx, decisionId) {
      const record = await reader.getDecision(tx, decisionId as `dec_${string}`);
      if (record === null) return null;
      return {
        decisionId: record.decisionId,
        decisionRevision: record.decisionRevision,
        obligationRevision: record.obligationRevision,
        procedureVersionId: record.procedureVersionId,
        snapshotId: record.snapshotId,
        matchedRuleIds: record.matchedRuleIds,
        evaluationTime: record.evaluationTime,
        dataOrigin: record.dataOrigin,
      };
    },
  };
}
