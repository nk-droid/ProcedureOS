import {
  EXECUTION_TERMINAL_STATES,
  EvidenceContractDefinitionV1Schema,
  RequestEvidenceVerificationPayload,
  RequestEvidenceVerificationResult,
} from '@procedureos/contracts';
import type { EvidenceCheckResult } from '@procedureos/contracts';
import { DomainRejection, defineCommand } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { scopeHashOf } from '../domain/gate.js';
import { evaluateObligationGate } from '../gate/evidence-gate.adapter.js';
import type { EvidenceRunReader, EvidenceVerifierRegistry } from '../ports/index.js';
import type { EvidenceRepository } from '../repo/evidence.repo.js';
import { EVIDENCE_AGGREGATE_TYPE, assessmentRow, evidenceResource } from './support.js';

export type RequestEvidenceVerificationDeps = {
  readonly repo: EvidenceRepository;
  readonly runs: EvidenceRunReader;
  /** Registered verifiers; without one every request is `SOURCE_UNAVAILABLE`. */
  readonly verifiers?: EvidenceVerifierRegistry;
};

const VerificationAudit = z.object({
  evidenceId: RequestEvidenceVerificationPayload.shape.evidenceId,
  obligationId: RequestEvidenceVerificationPayload.shape.obligationId,
  verifierKey: RequestEvidenceVerificationPayload.shape.verifierKey,
});

type Checks = Record<'schema' | 'applicability' | 'freshness' | 'integrity', EvidenceCheckResult>;

/**
 * `requestEvidenceVerification` (S12 design §4.1, §5.2, T12-016): runs one of the contract's
 * verifiers for an evidence version, as the invoking user, and records the outcome as a `VERIFIER`
 * assessment. `CONFIRMED` accepts only when the contract auto-accepts source confirmation, the
 * verifier is authoritative and every check passes; `UNABLE` records
 * `NOT_VERIFIABLE_BY_CONFIGURED_METHOD`, which can never be accepted.
 */
export function requestEvidenceVerificationCommand(deps: RequestEvidenceVerificationDeps) {
  return defineCommand({
    name: 'requestEvidenceVerification',
    payload: RequestEvidenceVerificationPayload,
    result: RequestEvidenceVerificationResult,
    permission: 'evidence.assess',
    readPermission: 'execution.read',
    auditPayload: VerificationAudit,
    // The `COMMAND` row names the run, not only the evidence aggregate (AUD-003).
    auditRefs: (_payload, result) => ({ executionId: result.runId }),

    // The same `EVIDENCE` facts as the assessment: `evidence.assess` is granted by the contract's
    // reviewer role, which only the facts carry.
    resource: (tx, payload, ctx) => evidenceResource(deps.repo, tx, ctx, payload.evidenceId),

    async handler(ctx, payload): Promise<HandlerResult<RequestEvidenceVerificationResult>> {
      const { tx, trusted } = ctx;
      const tenantId = trusted.tenantId;
      const record = await deps.repo.findRecord(tx, tenantId, payload.evidenceId);
      if (record?.obligation_id !== payload.obligationId) {
        throw new DomainRejection('NOT_FOUND', { reason: 'EVIDENCE_NOT_FOUND' });
      }
      const view = await deps.runs.getObligation(
        tx,
        tenantId,
        record.run_id as Parameters<EvidenceRunReader['getObligation']>[2],
        payload.obligationId,
      );
      if (view === null) throw new DomainRejection('NOT_FOUND', { reason: 'OBLIGATION_NOT_FOUND' });
      const { obligation } = view;
      if (
        (EXECUTION_TERMINAL_STATES as readonly string[]).includes(view.state) ||
        (obligation.status !== 'ACTIVE' && obligation.status !== 'REQUIRES_REVIEW')
      ) {
        throw new DomainRejection('STEP_NOT_ACTIONABLE', { reason: 'OBLIGATION_NOT_OPEN' });
      }
      if (record.contract_ref !== obligation.evidenceContractRef) {
        throw new DomainRejection('EVIDENCE_NOT_APPLICABLE', { reason: 'CONTRACT_MISMATCH' });
      }
      const stored = await deps.repo.findContractById(tx, tenantId, record.contract_id);
      if (stored === null)
        throw new DomainRejection('EVIDENCE_INVALID', { reason: 'CONTRACT_NOT_REGISTERED' });
      const contract = EvidenceContractDefinitionV1Schema.parse(stored.definition);

      const key = payload.verifierKey ?? contract.verification.verifiers?.[0];
      const verifier = key === undefined ? undefined : deps.verifiers?.get(key);
      if (
        key === undefined ||
        !(contract.verification.verifiers ?? []).includes(key) ||
        verifier === undefined
      ) {
        throw new DomainRejection('SOURCE_UNAVAILABLE', { reason: 'VERIFIER_NOT_AVAILABLE' });
      }
      const latest = (await deps.repo.latestAssessments(tx, tenantId, [record.id])).get(record.id);
      if (latest !== undefined && latest.acceptance !== 'PENDING') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'EVIDENCE_NOT_PENDING' });
      }

      const result = await verifier.verify(
        trusted,
        { evidenceId: record.id, evidenceType: record.evidence_type, reference: record.reference },
        record.contract_ref,
      );
      const checks: Checks = {
        schema: (latest?.schema_result ?? 'NOT_EVALUATED') as EvidenceCheckResult,
        applicability: (latest?.applicability_result ?? 'NOT_EVALUATED') as EvidenceCheckResult,
        freshness: (latest?.freshness_result ?? 'NOT_EVALUATED') as EvidenceCheckResult,
        integrity: (latest?.integrity_result ?? 'NOT_EVALUATED') as EvidenceCheckResult,
        ...result.checks,
      };
      const allPass =
        checks.schema === 'PASS' &&
        checks.applicability === 'PASS' &&
        checks.freshness !== 'FAIL' &&
        checks.freshness !== 'NOT_EVALUATED' &&
        checks.integrity !== 'FAIL' &&
        checks.integrity !== 'NOT_EVALUATED';
      const confirmed = result.outcome === 'CONFIRMED';
      const unable = result.outcome === 'UNABLE';
      const accepted =
        confirmed &&
        result.authoritative &&
        contract.verification.autoAcceptOnSourceConfirmed === true &&
        allPass;
      const acceptance = accepted ? 'ACCEPTED' : confirmed || unable ? 'PENDING' : 'REJECTED';
      const method = unable ? 'NOT_VERIFIABLE_BY_CONFIGURED_METHOD' : result.method;

      const assessed = assessmentRow({
        ctx,
        evidenceId: record.id,
        contractId: record.contract_id,
        runId: record.run_id,
        obligationId: obligation.obligationId,
        decisionId: obligation.decisionId,
        decisionRevision: view.decisionRevision,
        obligationRevision: view.obligationRevision,
        scopeHash: scopeHashOf(obligation.scope),
        kind: 'VERIFIER',
        checks,
        method,
        acceptance,
        verifier: {
          kind: 'SOURCE',
          verifierKey: verifier.key,
          verifierVersion: verifier.version,
          ...(result.source === undefined
            ? {}
            : { ...result.source, accessContext: 'INVOKING_USER', dataOrigin: view.dataOrigin }),
        },
        reasonCodes: result.reasonCodes,
        freshnessValidUntilMs: latest?.freshness_valid_until?.getTime() ?? null,
        dataOrigin: record.data_origin,
        namespace: record.namespace,
      });
      await deps.repo.insertAssessment(tx, assessed.row);
      const { verdict } = await evaluateObligationGate(
        deps.repo,
        tx,
        tenantId,
        obligation,
        ctx.now,
      );
      ctx.transition({
        aggregate: { type: EVIDENCE_AGGREGATE_TYPE, id: record.id },
        before: { state: 'PENDING', revision: record.version_no },
        after: { state: acceptance, revision: record.version_no },
        action: 'evidence.verified',
        refs: { executionId: record.run_id as `run_${string}` },
      });
      ctx.emit({
        eventType: 'EvidenceAssessmentRecorded',
        schemaVersion: 1,
        aggregate: { type: EVIDENCE_AGGREGATE_TYPE, id: record.id, revision: record.version_no },
        data: {
          runId: record.run_id,
          obligationId: obligation.obligationId,
          evidenceId: record.id,
          assessmentId: assessed.id,
          assessmentKind: 'VERIFIER',
          acceptance,
          method,
          checks,
          decisionRevision: view.decisionRevision,
          obligationRevision: view.obligationRevision,
          gateSatisfied: verdict.satisfied,
        },
        dataOrigin: record.data_origin as 'LIVE',
        ...(record.namespace === null ? {} : { namespace: record.namespace }),
      });
      return {
        result: {
          assessmentId: assessed.id,
          runId: record.run_id as RequestEvidenceVerificationResult['runId'],
          method,
          outcome: result.outcome,
        },
        revisions: {},
      };
    },
  });
}
