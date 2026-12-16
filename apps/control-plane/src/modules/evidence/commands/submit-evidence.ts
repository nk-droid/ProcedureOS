import {
  EVIDENCE_AGGREGATE,
  EXECUTION_TERMINAL_STATES,
  EvidenceSubmissionResult,
  SCOPE_MISMATCH_PREFIX,
  SubmitEvidencePayload,
} from '@procedureos/contracts';
import type { HoldQuery } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { evidenceContentHash } from '../domain/hashing.js';
import { scopeHashOf } from '../domain/gate.js';
import { runIntakeChecks } from '../domain/intake-checks.js';
import { evaluateObligationGate } from '../gate/evidence-gate.adapter.js';
import type { EvidenceContractSource, EvidenceRunReader } from '../ports/index.js';
import type { EvidenceRepository } from '../repo/evidence.repo.js';
import {
  EVIDENCE_AGGREGATE_TYPE,
  INTAKE_VERIFIER,
  assessmentRow,
  evidenceInvalid,
  instantOf,
  principalRef,
  resolveContract,
} from './support.js';

export type SubmitEvidenceDeps = {
  readonly repo: EvidenceRepository;
  readonly runs: EvidenceRunReader;
  /** S14 (IF-30): holds that forbid evidence collection. None until delivered. */
  readonly holds?: HoldQuery;
  /** Registers a contract the first time its obligation receives evidence. */
  readonly contracts?: EvidenceContractSource;
};

/** The audit row of a submission names the target, never the submitted content. */
const SubmitEvidenceAudit = z.object({
  runId: SubmitEvidencePayload.shape.runId,
  obligationId: SubmitEvidencePayload.shape.obligationId,
  stepId: SubmitEvidencePayload.shape.stepId,
  contractRef: SubmitEvidencePayload.shape.contractRef,
});

/**
 * `submitEvidence` (S12 design §4.1 and §5.3, T12-011): structured values and attestations. The
 * run, obligation, scope and revisions come from the runtime, never from the payload; the four
 * checks run as pure functions; the version and its intake assessment are stored together with
 * their events, and the answer carries the gate verdict after the write (S12-AC-002/003/006).
 * Intake never accepts: a submission waits for a verifier or a reviewer.
 */
export function submitEvidenceCommand(deps: SubmitEvidenceDeps) {
  return defineCommand({
    name: 'submitEvidence',
    payload: SubmitEvidencePayload,
    result: EvidenceSubmissionResult,
    permission: 'evidence.submit',
    readPermission: 'execution.read',
    auditPayload: SubmitEvidenceAudit,
    auditRefs: (payload) => ({ executionId: payload.runId }),

    // `evidence.submit` is granted on the step collecting the evidence (ASSIGNED, PARTICIPATING).
    async resource(tx, payload, ctx) {
      const facts = await deps.runs.authzFacts(tx, ctx, {
        kind: 'STEP',
        runId: payload.runId,
        stepId: payload.stepId,
      });
      return facts === null ? null : { ref: { kind: 'STEP', id: payload.stepId }, facts };
    },

    async handler(ctx, payload): Promise<HandlerResult<EvidenceSubmissionResult>> {
      const { tx, trusted, now } = ctx;
      const tenantId = trusted.tenantId;
      const nowMs = Date.parse(now);

      const view = await deps.runs.getObligation(tx, tenantId, payload.runId, payload.obligationId);
      if (view === null) throw new DomainRejection('NOT_FOUND', { reason: 'OBLIGATION_NOT_FOUND' });
      const { obligation } = view;

      const terminal = (EXECUTION_TERMINAL_STATES as readonly string[]).includes(view.state);
      if (
        terminal ||
        (obligation.status !== 'ACTIVE' && obligation.status !== 'REQUIRES_REVIEW') ||
        (obligation.stepIds.length > 0 && !obligation.stepIds.includes(payload.stepId))
      ) {
        throw new DomainRejection('STEP_NOT_ACTIONABLE', { reason: 'OBLIGATION_NOT_OPEN' });
      }
      if (
        payload.expectedRevisions.decisionRevision !== view.decisionRevision ||
        payload.expectedRevisions.obligationRevision !== view.obligationRevision
      ) {
        throw new DomainRejection('DECISION_SUPERSEDED', { reason: 'REVISIONS_STALE' });
      }
      if (obligation.evidenceContractRef !== payload.contractRef) {
        throw new DomainRejection('EVIDENCE_NOT_APPLICABLE', {
          fieldErrors: [fieldError(['payload', 'contractRef'], 'CUSTOM:CONTRACT_NOT_PINNED')],
          reason: 'CONTRACT_NOT_PINNED',
        });
      }

      if (deps.holds !== undefined) {
        const holds = await deps.holds.activeHolds(
          tx,
          {
            runId: view.runId,
            ...(obligation.nodeId === undefined ? {} : { nodeId: obligation.nodeId }),
            obligationKey: obligation.obligationKey,
            procedureId: view.procedureId,
            procedureVersionId: view.procedureVersionId,
          },
          'STEP_COMPLETION',
          now,
        );
        if (holds.some((hold) => !hold.allowsEvidenceCollection)) {
          throw new DomainRejection('HOLD_ACTIVE', { reason: 'HOLD_FORBIDS_EVIDENCE_COLLECTION' });
        }
      }

      const contract = await resolveContract(
        deps,
        ctx,
        view.procedureVersionId,
        payload.contractRef,
      );
      const { content } = payload;
      if (!contract.definition.acceptedTypes.includes(content.type)) {
        throw evidenceInvalid([{ path: 'type', code: 'TYPE_NOT_ACCEPTED' }], 'TYPE_NOT_ACCEPTED');
      }

      const fields = content.fields ?? {};
      const intake = runIntakeChecks(contract.definition, {
        fields,
        nowMs,
        runDimensions: view.scopeDimensions,
      });
      if (intake.checks.schema === 'FAIL') {
        throw evidenceInvalid(intake.schemaIssues, 'SCHEMA_CHECK_FAILED');
      }
      if (intake.checks.applicability === 'FAIL') {
        const dimensions = intake.reasonCodes
          .filter((code) => code.startsWith(SCOPE_MISMATCH_PREFIX))
          .map((code) => code.slice(SCOPE_MISMATCH_PREFIX.length));
        throw new DomainRejection('EVIDENCE_NOT_APPLICABLE', {
          fieldErrors: dimensions.map((dim) =>
            fieldError(['payload', 'content', 'fields', dim], 'CUSTOM:SCOPE_DIMENSION_MISMATCH'),
          ),
          reason: `${SCOPE_MISMATCH_PREFIX}${dimensions[0] ?? ''}`,
        });
      }

      const contentHash = evidenceContentHash({
        type: content.type,
        ...(content.type === 'ATTESTATION' ? { statement: content.statement } : {}),
        fields,
      });
      const duplicateOf = await deps.repo.findByContentHash(
        tx,
        tenantId,
        obligation.obligationId,
        contentHash,
      );

      const evidenceId = ctx.ids.next('evd');
      const scopeHash = scopeHashOf(obligation.scope);
      await deps.repo.insertRecord(tx, {
        id: evidenceId,
        tenant_id: tenantId,
        lineage_id: evidenceId,
        version_no: 1,
        record_kind: 'SUBMISSION',
        run_id: view.runId,
        procedure_version_id: view.procedureVersionId,
        step_id: payload.stepId,
        ...(obligation.nodeId === undefined ? {} : { node_id: obligation.nodeId }),
        obligation_id: obligation.obligationId,
        obligation_key: obligation.obligationKey,
        decision_id: obligation.decisionId,
        decision_revision: view.decisionRevision,
        obligation_revision: view.obligationRevision,
        contract_id: contract.id,
        contract_ref: payload.contractRef,
        evidence_type: content.type,
        ...(content.type === 'STRUCTURED_VALUE' || content.fields !== undefined
          ? { payload: JSON.stringify(fields) }
          : {}),
        ...(content.type === 'ATTESTATION'
          ? { attestation: JSON.stringify({ statement: content.statement }) }
          : {}),
        content_hash: contentHash,
        ...(duplicateOf === null ? {} : { duplicate_of: duplicateOf }),
        declared_scope: JSON.stringify(intake.declaredScope),
        run_scope: JSON.stringify({
          ...(obligation.scope === undefined
            ? {}
            : { scopeVersionId: obligation.scope.scopeVersionId }),
          scopeHash,
          dimensions: view.scopeDimensions,
        }),
        observed_at: instantOf(intake.observedAtMs),
        expires_at: instantOf(intake.expiresAtMs),
        ...(intake.issuerId === null ? {} : { issuer_id: intake.issuerId }),
        ...(intake.documentVersion === null ? {} : { document_version: intake.documentVersion }),
        provenance_class: 'USER_PROVIDED',
        submitted_by: JSON.stringify(principalRef(trusted)),
        submitted_at: new Date(now),
        data_origin: view.dataOrigin,
        ...(view.namespace === null ? {} : { namespace: view.namespace }),
        correlation_id: trusted.correlationId,
      });

      const assessed = assessmentRow({
        ctx,
        evidenceId,
        contractId: contract.id,
        runId: view.runId,
        obligationId: obligation.obligationId,
        decisionId: obligation.decisionId,
        decisionRevision: view.decisionRevision,
        obligationRevision: view.obligationRevision,
        scopeHash,
        kind: 'AUTOMATED_INTAKE',
        checks: intake.checks,
        method: 'SUBMITTED_UNVERIFIED',
        acceptance: intake.acceptance,
        verifier: INTAKE_VERIFIER,
        reasonCodes: intake.reasonCodes,
        freshnessValidUntilMs: intake.freshnessValidUntilMs,
        dataOrigin: view.dataOrigin,
        namespace: view.namespace,
      });
      await deps.repo.insertAssessment(tx, assessed.row);

      const aggregate = { type: EVIDENCE_AGGREGATE_TYPE, id: evidenceId, revision: 1 };
      ctx.transition({
        aggregate: { type: aggregate.type, id: aggregate.id },
        before: null,
        after: { state: intake.acceptance, revision: 1 },
        action: 'evidence.submitted',
        refs: { executionId: view.runId },
      });
      ctx.emit({
        eventType: 'EvidenceSubmitted',
        schemaVersion: 1,
        aggregate,
        data: {
          runId: view.runId,
          obligationId: obligation.obligationId,
          obligationKey: obligation.obligationKey,
          evidenceId,
          lineageId: evidenceId,
          versionNo: 1,
          evidenceType: content.type,
          recordKind: 'SUBMISSION',
          contractRef: payload.contractRef,
          intakeAcceptance: intake.acceptance,
        },
        dataOrigin: view.dataOrigin,
        ...(view.namespace === null ? {} : { namespace: view.namespace }),
      });

      const { verdict } = await evaluateObligationGate(deps.repo, tx, tenantId, obligation, now);
      ctx.emit({
        eventType: 'EvidenceAssessmentRecorded',
        schemaVersion: 1,
        aggregate,
        data: {
          runId: view.runId,
          obligationId: obligation.obligationId,
          evidenceId,
          assessmentId: assessed.id,
          assessmentKind: 'AUTOMATED_INTAKE',
          acceptance: intake.acceptance,
          method: 'SUBMITTED_UNVERIFIED',
          checks: intake.checks,
          decisionRevision: view.decisionRevision,
          obligationRevision: view.obligationRevision,
          gateSatisfied: verdict.satisfied,
        },
        dataOrigin: view.dataOrigin,
        ...(view.namespace === null ? {} : { namespace: view.namespace }),
      });

      return {
        result: {
          evidenceId,
          lineageId: evidenceId,
          versionNo: 1,
          intakeAssessmentId: assessed.id,
          checks: intake.checks,
          verificationMethod: 'SUBMITTED_UNVERIFIED',
          acceptance: intake.acceptance,
          reasonCodes: intake.reasonCodes as EvidenceSubmissionResult['reasonCodes'],
          gate: {
            satisfied: verdict.satisfied,
            reasonCodes: verdict.reasonCodes as EvidenceSubmissionResult['reasonCodes'],
          },
        },
        revisions: { [`${EVIDENCE_AGGREGATE}:${evidenceId}`]: 1 },
      };
    },
  });
}
