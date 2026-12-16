import { formatInstant } from '@procedureos/contracts';
import type {
  EvidenceAcceptance,
  EvidenceAssessmentKind,
  EvidenceCheckResult,
  EvidenceVerificationMethod,
  Instant,
  PrefixedId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, fieldError } from '@procedureos/kernel';
import type { HandlerContext, ResolvedResource } from '@procedureos/kernel';
import type { EvidenceContractSource } from '../ports/index.js';
import type {
  EvidenceRepository,
  NewAssessment,
  RecordRow,
  StoredContract,
} from '../repo/evidence.repo.js';

export const EVIDENCE_AGGREGATE_TYPE = 'evidence';

/** `PrincipalRef` of the evidence row (design §3.11): who and through which surface. */
export function principalRef(ctx: TrustedContext): Record<string, unknown> {
  const p = ctx.principal;
  return {
    type: p.type,
    ...(p.type === 'USER' || p.type === 'AGENT_ON_BEHALF_OF_USER'
      ? { accountId: p.accountId }
      : {}),
    ...(p.type === 'SYSTEM_JOB' ? { jobKey: p.jobKey } : {}),
    surface: ctx.surface,
  };
}

export const accountIdOf = (ctx: TrustedContext): string | null =>
  ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER'
    ? ctx.principal.accountId
    : null;

export const instantOf = (ms: number | null): Date | null => (ms === null ? null : new Date(ms));
export const isoOf = (ms: number): Instant => formatInstant(new Date(ms));

/** `EVIDENCE_INVALID`: the submission is wrong; paths and codes only, never the submitted values. */
export const evidenceInvalid = (
  codes: readonly { readonly path: string; readonly code: string }[],
  reason: string,
) =>
  new DomainRejection('EVIDENCE_INVALID', {
    fieldErrors: codes.map(({ path, code }) =>
      fieldError(['payload', 'content', ...path.split('.')], `CUSTOM:${code}`),
    ),
    reason,
  });

export type AssessmentInput = {
  readonly ctx: HandlerContext;
  readonly evidenceId: string;
  readonly contractId: string;
  readonly runId: string;
  readonly obligationId: string;
  readonly decisionId: string;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly scopeHash: string;
  readonly kind: EvidenceAssessmentKind;
  readonly checks: {
    readonly schema: EvidenceCheckResult;
    readonly applicability: EvidenceCheckResult;
    readonly freshness: EvidenceCheckResult;
    readonly integrity: EvidenceCheckResult;
  };
  readonly method: EvidenceVerificationMethod;
  readonly acceptance: EvidenceAcceptance;
  readonly verifier: Record<string, unknown>;
  readonly statement?: string;
  readonly reasonCodes: readonly string[];
  readonly reasonText?: string;
  readonly freshnessValidUntilMs: number | null;
  readonly dataOrigin: string;
  readonly namespace: string | null;
};

/** One `evidence_assessments` row, with the command's single `now` and correlation ID. */
export function assessmentRow(input: AssessmentInput): {
  readonly id: PrefixedId<'eva'>;
  readonly row: NewAssessment;
} {
  const { ctx } = input;
  const id = ctx.ids.next('eva');
  return {
    id,
    row: {
      id,
      tenant_id: ctx.trusted.tenantId,
      evidence_id: input.evidenceId,
      contract_id: input.contractId,
      run_id: input.runId,
      obligation_id: input.obligationId,
      decision_id: input.decisionId,
      decision_revision: input.decisionRevision,
      obligation_revision: input.obligationRevision,
      scope_hash: input.scopeHash,
      assessment_kind: input.kind,
      schema_result: input.checks.schema,
      applicability_result: input.checks.applicability,
      freshness_result: input.checks.freshness,
      integrity_result: input.checks.integrity,
      verification_method: input.method,
      acceptance: input.acceptance,
      verifier: JSON.stringify(input.verifier),
      ...(input.statement === undefined ? {} : { statement: input.statement }),
      reason_codes: [...input.reasonCodes],
      ...(input.reasonText === undefined ? {} : { reason_text: input.reasonText }),
      freshness_valid_until: instantOf(input.freshnessValidUntilMs),
      assessed_at: new Date(ctx.now),
      data_origin: input.dataOrigin,
      ...(input.namespace === null ? {} : { namespace: input.namespace }),
      correlation_id: ctx.trusted.correlationId,
    },
  };
}

/** The system verifier recorded on automated intake assessments. */
export const INTAKE_VERIFIER = {
  kind: 'SYSTEM',
  verifierKey: 'intake',
  verifierVersion: '1',
} as const;

/**
 * The registered contract of an obligation, registered from the pinned version the first time it
 * is needed. A contract nobody can supply is `EVIDENCE_INVALID`: the obligation cannot be met.
 */
export async function resolveContract(
  deps: { readonly repo: EvidenceRepository; readonly contracts?: EvidenceContractSource },
  ctx: HandlerContext,
  procedureVersionId: PrefixedId<'pv'>,
  ref: string,
): Promise<StoredContract> {
  const { tx, trusted } = ctx;
  const stored = await deps.repo.findContract(tx, trusted.tenantId, ref);
  if (stored !== null) return stored;
  const definition = await deps.contracts?.load(tx, trusted.tenantId, procedureVersionId, ref);
  if (definition === undefined || definition === null) {
    throw new DomainRejection('EVIDENCE_INVALID', { reason: 'CONTRACT_NOT_REGISTERED' });
  }
  return deps.repo.registerContract(tx, {
    tenantId: trusted.tenantId,
    id: ctx.ids.next('evc'),
    definition,
    correlationId: trusted.correlationId,
    firstProcedureVersionId: procedureVersionId,
  });
}

/** The account that submitted the evidence version, when a user did. */
export const submitterOf = (row: RecordRow): string | null => {
  const by = row.submitted_by as { accountId?: unknown } | null;
  return typeof by?.accountId === 'string' ? by.accountId : null;
};

/**
 * S8's resource for a command on one evidence version: the submitter, the contract's reviewer
 * role binding and the latest acceptance, as the `evidence.assess` grant reads them.
 */
export async function evidenceResource(
  repo: EvidenceRepository,
  tx: Tx,
  ctx: TrustedContext,
  evidenceId: string,
): Promise<ResolvedResource | null> {
  const record = await repo.findRecord(tx, ctx.tenantId, evidenceId);
  if (record === null) return null;
  const contract = await repo.findContractById(tx, ctx.tenantId, record.contract_id);
  const latest = (await repo.latestAssessments(tx, ctx.tenantId, [record.id])).get(record.id);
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
}
