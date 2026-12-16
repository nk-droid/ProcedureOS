import type {
  DecisionRecordReader,
  QualificationGateway,
  QualificationPublicationDiagnostic,
} from '@procedureos/contracts';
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

/**
 * BND-001 publication check (T13-023, S13-AC-034) for S06/S09 publication validation: a
 * qualification procedure without `decisionAuthority`, or with external authority while it is
 * disabled, is an `ERROR` that blocks publishing. S09's publish flow has no extension point for it
 * yet; its composition calls this once one lands.
 */
export function qualificationPublicationCheck(
  ir: unknown,
  options: { readonly externalAuthorityEnabled: boolean },
): readonly QualificationPublicationDiagnostic[] {
  return manufacturingQualificationEngine.publicationCheck(ir, options);
}
