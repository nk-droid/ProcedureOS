import {
  EXECUTION_TERMINAL_STATES,
  EvidenceContractDefinitionV1Schema,
  RecordEvidenceAssessmentPayload,
  RecordEvidenceAssessmentResult,
} from '@procedureos/contracts';
import type { EvidenceContractDefinitionV1 } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { checkApplicability } from '../domain/applicability.js';
import { checkFreshness } from '../domain/freshness.js';
import { scopeHashOf } from '../domain/gate.js';
import { checkSchema } from '../domain/intake-checks.js';
import { evaluateObligationGate } from '../gate/evidence-gate.adapter.js';
import type { EvidenceAuthorization, EvidenceRunReader } from '../ports/index.js';
import type { EvidenceRepository, RecordRow } from '../repo/evidence.repo.js';
import { EVIDENCE_AGGREGATE_TYPE, accountIdOf, assessmentRow, evidenceInvalid } from './support.js';

export type RecordEvidenceAssessmentDeps = {
  readonly repo: EvidenceRepository;
  readonly runs: EvidenceRunReader;
  /** Resolves the contract's reviewer role mapping; without it the command's permission decides. */
  readonly authorization?: EvidenceAuthorization;
};

const AssessmentAudit = z.object({
  evidenceId: RecordEvidenceAssessmentPayload.shape.evidenceId,
  obligationId: RecordEvidenceAssessmentPayload.shape.obligationId,
  method: RecordEvidenceAssessmentPayload.shape.method,
  acceptance: RecordEvidenceAssessmentPayload.shape.acceptance,
});

const roleKeyOf = (binding: string): string => binding.slice('role-mapping:'.length);
const submitterOf = (row: RecordRow): string | null => {
  const by = row.submitted_by as { accountId?: unknown } | null;
  return typeof by?.accountId === 'string' ? by.accountId : null;
};

/**
 * `recordEvidenceAssessment` (S12 design §4.1, T12-016): a reviewer attests evidence. The reviewer
 * holds `evidence.assess` and the contract's reviewer role, and is not the submitter (and for
 * `NOT_SUBMITTER_NOT_REQUESTER` contracts not the requester): `SOD_VIOLATION` otherwise. The
 * time-dependent checks are recomputed now, so a reviewer cannot accept what is expired or no
 * longer applies (`EVIDENCE_NOT_APPLICABLE`, `EVIDENCE_INVALID`); the stored CHECK repeats that rule.
 */
export function recordEvidenceAssessmentCommand(deps: RecordEvidenceAssessmentDeps) {
  return defineCommand({
    name: 'recordEvidenceAssessment',
    payload: RecordEvidenceAssessmentPayload,
    result: RecordEvidenceAssessmentResult,
    permission: 'evidence.assess',
    readPermission: 'execution.read',
    auditPayload: AssessmentAudit,

    async resource(tx, payload, ctx) {
      const record = await deps.repo.findRecord(tx, ctx.tenantId, payload.evidenceId);
      if (record === null) return null;
      const contract = await deps.repo.findContractById(tx, ctx.tenantId, record.contract_id);
      const latest = (await deps.repo.latestAssessments(tx, ctx.tenantId, [record.id])).get(
        record.id,
      );
      return {
        ref: { kind: 'EVIDENCE', id: record.id },
        facts: {
          kind: 'EVIDENCE',
          evidenceId: record.id,
          submittedByAccountId: submitterOf(record) ?? '',
          ...(contract?.definition.verification.reviewerAuthority === undefined
            ? {}
            : {
                reviewerRoleBinding: contract.definition.verification.reviewerAuthority.roleBinding,
              }),
          acceptance: (latest?.acceptance ?? 'PENDING') as
            'PENDING' | 'ACCEPTED' | 'REJECTED' | 'INVALIDATED',
          loadedAt: ctx.receivedAt,
          loadedBy: 'evidence',
        },
      };
    },

    async handler(ctx, payload): Promise<HandlerResult<RecordEvidenceAssessmentResult>> {
      const { tx, trusted, now } = ctx;
      const tenantId = trusted.tenantId;
      const nowMs = Date.parse(now);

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

      const terminal = (EXECUTION_TERMINAL_STATES as readonly string[]).includes(view.state);
      if (terminal || (obligation.status !== 'ACTIVE' && obligation.status !== 'REQUIRES_REVIEW')) {
        throw new DomainRejection('STEP_NOT_ACTIONABLE', { reason: 'OBLIGATION_NOT_OPEN' });
      }
      if (
        payload.expectedRevisions.decisionRevision !== view.decisionRevision ||
        payload.expectedRevisions.obligationRevision !== view.obligationRevision
      ) {
        throw new DomainRejection('DECISION_SUPERSEDED', { reason: 'REVISIONS_STALE' });
      }
      if (
        (await deps.repo.latestVersionNo(tx, tenantId, record.lineage_id)) !== record.version_no
      ) {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'EVIDENCE_SUPERSEDED' });
      }
      if (record.record_kind === 'WITHDRAWAL') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'EVIDENCE_WITHDRAWN' });
      }
      if (record.contract_ref !== obligation.evidenceContractRef) {
        throw new DomainRejection('EVIDENCE_NOT_APPLICABLE', {
          fieldErrors: [fieldError(['payload', 'evidenceId'], 'CUSTOM:CONTRACT_MISMATCH')],
          reason: 'CONTRACT_MISMATCH',
        });
      }

      const stored = await deps.repo.findContractById(tx, tenantId, record.contract_id);
      if (stored === null)
        throw new DomainRejection('EVIDENCE_INVALID', { reason: 'CONTRACT_NOT_REGISTERED' });
      const contract: EvidenceContractDefinitionV1 = EvidenceContractDefinitionV1Schema.parse(
        stored.definition,
      );
      const authority = contract.verification.reviewerAuthority;
      if (
        !contract.verification.acceptableMethods.includes(payload.method) ||
        authority === undefined
      ) {
        throw new DomainRejection('EVIDENCE_INVALID', {
          fieldErrors: [fieldError(['payload', 'method'], 'CUSTOM:METHOD_NOT_ACCEPTABLE')],
          reason: 'METHOD_NOT_ACCEPTABLE',
        });
      }

      const assessor = accountIdOf(trusted);
      if (assessor === null)
        throw new DomainRejection('FORBIDDEN', { reason: 'ASSESSOR_NOT_A_USER' });
      const roleKey = roleKeyOf(authority.roleBinding);
      if (
        deps.authorization !== undefined &&
        !(await deps.authorization.hasRoleMapping(trusted, assessor, roleKey, now))
      ) {
        throw new DomainRejection('FORBIDDEN', { reason: 'REVIEWER_ROLE_NOT_HELD' });
      }
      // Independence (S12-DR-036): the contract names who may not assess.
      const requester = view.requesterAccountId;
      if (
        assessor === submitterOf(record) ||
        (authority.independence === 'NOT_SUBMITTER_NOT_REQUESTER' && assessor === requester)
      ) {
        throw new DomainRejection('SOD_VIOLATION', { reason: 'ASSESSOR_NOT_INDEPENDENT' });
      }

      const latest = (await deps.repo.latestAssessments(tx, tenantId, [record.id])).get(record.id);
      if (latest !== undefined && latest.acceptance !== 'PENDING') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'EVIDENCE_NOT_PENDING' });
      }

      // Recompute everything that depends on time or on the run (design §5.2).
      const fields = (record.payload ?? {}) as Record<string, unknown>;
      const schema = checkSchema(contract, fields);
      const claims = (record.declared_scope ?? {}) as Record<string, string | undefined>;
      const applicability = checkApplicability(contract.scopeBinding, claims, view.scopeDimensions);
      const freshness = checkFreshness(
        contract.freshness,
        {
          expiresAtMs: record.expires_at?.getTime() ?? null,
          observedAtMs: record.observed_at?.getTime() ?? null,
          submittedAtMs: record.submitted_at.getTime(),
        },
        nowMs,
      );
      const integrity = latest?.integrity_result ?? 'NOT_APPLICABLE';
      const checks = {
        schema: schema.result,
        applicability: applicability.result,
        freshness: freshness.result,
        integrity: integrity as 'PASS' | 'FAIL' | 'NOT_EVALUATED' | 'NOT_APPLICABLE',
      };
      if (payload.acceptance === 'ACCEPTED') {
        if (checks.schema !== 'PASS') {
          throw evidenceInvalid(schema.issues, 'SCHEMA_CHECK_FAILED');
        }
        if (checks.applicability !== 'PASS') {
          throw new DomainRejection('EVIDENCE_NOT_APPLICABLE', {
            fieldErrors: [fieldError(['payload', 'evidenceId'], 'CUSTOM:SCOPE_DIMENSION_MISMATCH')],
            reason: applicability.reasonCodes[0] ?? 'SCOPE_UNRESOLVED',
          });
        }
        if (checks.freshness === 'FAIL' || checks.integrity === 'FAIL') {
          throw new DomainRejection('EVIDENCE_INVALID', {
            reason: freshness.reasonCodes[0] ?? 'INTEGRITY_HASH_MISSING',
          });
        }
      }

      const reasonCodes = [
        ...(payload.reasonCodes ?? []),
        payload.acceptance === 'ACCEPTED' ? 'REVIEWER_ACCEPTED' : 'REVIEWER_REJECTED',
      ];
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
        kind: 'REVIEWER',
        checks,
        method: 'HUMAN_ATTESTED',
        acceptance: payload.acceptance,
        verifier: {
          kind: 'HUMAN',
          accountId: assessor,
          roleKey,
          authzPolicyVersionId: ctx.authz?.policyVersionId ?? 'unknown',
          ...(ctx.authz?.viaDelegationId === undefined
            ? {}
            : { viaDelegationId: ctx.authz.viaDelegationId }),
        },
        statement: payload.statement,
        reasonCodes: [...new Set(reasonCodes)],
        ...(payload.reason === undefined ? {} : { reasonText: payload.reason }),
        freshnessValidUntilMs: freshness.validUntilMs,
        dataOrigin: record.data_origin,
        namespace: record.namespace,
      });
      await deps.repo.insertAssessment(tx, assessed.row);

      const { verdict } = await evaluateObligationGate(deps.repo, tx, tenantId, obligation, now);
      ctx.transition({
        aggregate: { type: EVIDENCE_AGGREGATE_TYPE, id: record.id },
        before: { state: 'PENDING', revision: record.version_no },
        after: { state: payload.acceptance, revision: record.version_no },
        action: 'evidence.assessed',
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
          assessmentKind: 'REVIEWER',
          acceptance: payload.acceptance,
          method: 'HUMAN_ATTESTED',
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
          acceptance: payload.acceptance,
          checks,
          method: 'HUMAN_ATTESTED',
          gate: {
            satisfied: verdict.satisfied,
            reasonCodes:
              verdict.reasonCodes as RecordEvidenceAssessmentResult['gate']['reasonCodes'],
          },
        },
        revisions: {},
      };
    },
  });
}
