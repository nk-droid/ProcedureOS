import {
  PROCEDURE_DRAFT_AGGREGATE,
  PROCEDURE_VERSION_AGGREGATE,
  ProcedureSubmittedForReview,
  SubmitProcedureForReviewPayload,
  SubmitProcedureForReviewResult,
  evaluatedPrincipalOf,
  semverSort,
  sha256Canonical,
} from '@procedureos/contracts';
import type { GateResult, SubmitProcedureForReviewResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { hashCandidate } from '../../domain/candidate.js';
import { evaluateSubmitGates, failedGates } from '../../domain/gates/submit-gates.js';
import { requireUserPrincipal } from '../../domain/principal-policy.js';
import { BUILT_IN_POLICY_DEFAULTS, effectivePolicies } from '../../domain/review-policy.js';
import { readDraft, insertDraftRevision, writeDraftStatus } from '../../infra/draft-repository.js';
import { readProcedure } from '../../infra/procedure-repository.js';
import { insertReview, insertVersion, usedSemvers } from '../../infra/version-repository.js';
import type { CompileResult, CompilerPort } from '../../ports/compiler.js';
import type { CoverageLedgerQuery } from '../../ports/coverage-ledger.js';
import type { TenantPolicyDefaults } from '../../ports/tenant-defaults.js';
import { procedureResource } from '../catalog.js';
import { assertOpen, lockedDraftRevision } from '../draft-support.js';
import { stale } from '../version-support.js';

export type SubmitDeps = {
  readonly compiler?: CompilerPort | undefined;
  readonly ledger?: CoverageLedgerQuery | undefined;
  readonly defaults?: TenantPolicyDefaults | undefined;
};

/** The synchronous compile budget at submission (design §5.4). */
export const SUBMIT_COMPILE_TIMEOUT_MS = 10_000;

const SubmitAudit = z.object({
  draftId: SubmitProcedureForReviewPayload.shape.draftId,
  semver: SubmitProcedureForReviewPayload.shape.semver,
  effectivity: SubmitProcedureForReviewPayload.shape.effectivity,
  applicability: SubmitProcedureForReviewPayload.shape.applicability,
  requestedReviewerAccountIds: SubmitProcedureForReviewPayload.shape.requestedReviewerAccountIds,
  changeReviewId: SubmitProcedureForReviewPayload.shape.changeReviewId,
});

const unavailable = (reason: string) => new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason });

async function compileWithin(
  compiler: CompilerPort,
  ctx: Parameters<CompilerPort['compile']>[0],
  document: unknown,
): Promise<CompileResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<'TIMEOUT'>((resolve) => {
    timer = setTimeout(() => {
      resolve('TIMEOUT');
    }, SUBMIT_COMPILE_TIMEOUT_MS);
  });
  try {
    const compiled = await Promise.race([
      compiler.compile(ctx, { document, target: 'CANDIDATE' }),
      timeout,
    ]);
    if (compiled === 'TIMEOUT') throw unavailable('COMPILER_TIMEOUT');
    return compiled;
  } catch (error) {
    if (error instanceof DomainRejection) throw error;
    throw unavailable('COMPILER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `submitProcedureForReview` (S09 design §5.4, T09-013; S09-DR-020, 021): freezes an open draft
 * into a candidate version `IN_REVIEW`. The draft is compiled for this exact document, the submit
 * gates run (`PUBLICATION_BLOCKED` names every failing one), the semver must beat every version
 * the procedure has had, and the candidate keeps the document, the IR and a hash over both and the
 * release terms. The draft locks until the candidate is returned or published.
 */
export function submitProcedureForReviewCommand(deps: SubmitDeps = {}) {
  return defineCommand({
    name: 'submitProcedureForReview',
    payload: SubmitProcedureForReviewPayload,
    result: SubmitProcedureForReviewResult,
    permission: 'procedure.own',
    readPermission: 'procedure.read',
    requireExpected: true,
    auditPayload: SubmitAudit,
    auditRefs: (_payload, result) => ({ procedureVersionId: result.versionId }),

    async resource(tx, { draftId }, ctx) {
      const draft = await readDraft(tx, ctx.tenantId, draftId);
      if (draft === null) return null;
      const procedure = await readProcedure(tx, ctx.tenantId, draft.procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const tenantId = trusted.tenantId;
      const submitter = requireUserPrincipal(trusted);
      const revision = lockedDraftRevision(ctx, payload.draftId);
      const draft = await readDraft(ctx.tx, tenantId, payload.draftId);
      if (draft === null) throw new DomainRejection('NOT_FOUND', { reason: 'DRAFT_NOT_FOUND' });
      assertOpen(draft);
      await ctx.lock('procedure', draft.procedureId);
      const procedure = await readProcedure(ctx.tx, tenantId, draft.procedureId);
      if (procedure === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
      if (procedure.status === 'ARCHIVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'draftId'], 'CUSTOM:PROCEDURE_ARCHIVED')],
          reason: 'PROCEDURE_ARCHIVED',
        });
      }
      if (deps.compiler === undefined || deps.ledger === undefined) {
        throw unavailable('SUBMISSION_PORTS_NOT_WIRED');
      }

      // The semver must beat every version the procedure has had (E-04).
      const wanted = semverSort(payload.semver);
      const beaten = (await usedSemvers(ctx.tx, tenantId, procedure.id)).every((used) => {
        const other = semverSort(used);
        if (wanted === null || other === null) return false;
        return (
          wanted[0] > other[0] ||
          (wanted[0] === other[0] &&
            (wanted[1] > other[1] || (wanted[1] === other[1] && wanted[2] > other[2])))
        );
      });
      if (wanted === null || !beaten) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'semver'], 'CUSTOM:SEMVER_NOT_GREATER')],
          reason: 'SEMVER_NOT_GREATER',
        });
      }

      const compiled = await compileWithin(deps.compiler, trusted, draft.document);
      let blockers: Awaited<ReturnType<CoverageLedgerQuery['publicationBlockers']>>;
      try {
        blockers = await deps.ledger.publicationBlockers(ctx.tx, trusted, {
          draftId: draft.id,
          snapshotIds: draft.sourceSnapshotIds,
        });
      } catch {
        throw unavailable('COVERAGE_LEDGER_UNAVAILABLE');
      }
      const gates: GateResult[] = evaluateSubmitGates({
        now: ctx.now,
        compilation: {
          errorCount: compiled.errorCount,
          hasIr: typeof compiled.ir === 'object' && compiled.ir !== null,
          irSchemaVersion: compiled.irSchemaVersion,
          supportedIrSchemaVersions: deps.compiler.supportedIrSchemaVersions(),
          resolvedDependencies: compiled.resolvedDependencies,
        },
        yamlValid: draft.yamlValid,
        unresolvedMaterialClauseIds: blockers.unresolvedMaterial.map((c) => c.clauseId),
        effectivity: {
          mode: payload.effectivity.effectiveFrom.mode,
          at:
            payload.effectivity.effectiveFrom.mode === 'FIXED'
              ? payload.effectivity.effectiveFrom.at
              : undefined,
          until: payload.effectivity.effectiveUntil,
        },
      });
      const failed = failedGates(gates);
      if (failed.length > 0) {
        throw new DomainRejection('PUBLICATION_BLOCKED', {
          fieldErrors: failed.map((g) => fieldError(['gates', g.gate], `CUSTOM:${g.gate}`)),
          reason: 'GATES_FAILED',
        });
      }

      const defaults = (await deps.defaults?.get(ctx.tx, trusted)) ?? BUILT_IN_POLICY_DEFAULTS;
      const policies = effectivePolicies(defaults, procedure.policyOverrides);
      const contributors = draft.contributors.some((c) => c.accountId === submitter)
        ? [...draft.contributors]
        : [
            ...draft.contributors,
            { accountId: submitter, firstAt: ctx.now, lastAt: ctx.now, saves: 0 },
          ];
      const { effectiveFrom } = payload.effectivity;
      const requestedEffectiveFrom = effectiveFrom.mode === 'FIXED' ? effectiveFrom.at : null;
      const applicabilityHash = sha256Canonical(payload.applicability);
      const candidateHash = hashCandidate({
        procedureKey: procedure.key,
        semver: payload.semver,
        pdlHash: draft.documentHash,
        irHash: compiled.irHash,
        irSchemaVersion: compiled.irSchemaVersion,
        compilerVersion: compiled.compilerVersion,
        compilerOptionsHash: compiled.optionsHash,
        releaseNotes: payload.releaseNotes,
        effectiveFromMode: effectiveFrom.mode,
        requestedEffectiveFrom,
        effectiveUntil: payload.effectivity.effectiveUntil ?? null,
        applicabilityHash,
        baseVersionId: draft.baseVersionId,
        changeReviewId: payload.changeReviewId ?? null,
        reviewPolicy: policies.review,
        gatePolicy: policies.gates,
        contributors: contributors.map((c) => c.accountId),
      });

      const versionId = ctx.ids.nextAt('pv', ctx.now);
      const inserted = await insertVersion(ctx.tx, tenantId, {
        id: versionId,
        procedureId: procedure.id,
        procedureKey: procedure.key,
        semver: payload.semver,
        semverSort: wanted,
        draftId: draft.id,
        draftRevision: revision,
        baseVersionId: draft.baseVersionId,
        pdlDocument: draft.document,
        pdlHash: draft.documentHash,
        pdlSchemaVersion: draft.schemaVersion,
        yamlText: draft.yamlText,
        compilationId: compiled.compilationId,
        ir: compiled.ir,
        irHash: compiled.irHash,
        irSchemaVersion: compiled.irSchemaVersion,
        compilerVersion: compiled.compilerVersion,
        compilerOptionsHash: compiled.optionsHash,
        candidateHash,
        releaseNotes: payload.releaseNotes,
        effectiveFromMode: effectiveFrom.mode,
        requestedEffectiveFrom,
        effectiveUntil: payload.effectivity.effectiveUntil ?? null,
        applicability: payload.applicability,
        applicabilityHash,
        reviewPolicy: policies.review,
        gatePolicy: policies.gates,
        changeReviewId: payload.changeReviewId ?? null,
        contributors,
        submittedBy: evaluatedPrincipalOf(trusted.principal),
        now: ctx.now,
      });
      if (!inserted) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'semver'], 'CUSTOM:SEMVER_NOT_GREATER')],
          reason: 'SEMVER_TAKEN',
        });
      }

      const next = revision + 1;
      await insertDraftRevision(ctx.tx, tenantId, {
        id: ctx.ids.nextAt('drv', ctx.now),
        draftId: draft.id,
        draftRevision: next,
        kind: 'SUBMISSION',
        document: draft.document,
        documentHash: draft.documentHash,
        yamlText: draft.yamlText,
        savedBy: evaluatedPrincipalOf(trusted.principal),
        editSessionId: null,
        now: ctx.now,
      });
      const reviewers = [...new Set(payload.requestedReviewerAccountIds ?? [])];
      for (const reviewerAccountId of reviewers) {
        await insertReview(ctx.tx, tenantId, {
          id: ctx.ids.nextAt('prv', ctx.now),
          versionId,
          reviewerAccountId,
          requestedBy: evaluatedPrincipalOf(trusted.principal),
          candidateHash,
          now: ctx.now,
        });
      }
      const locked = await writeDraftStatus(
        ctx.tx,
        tenantId,
        draft.id,
        revision,
        {
          status: 'LOCKED_IN_REVIEW',
          candidateVersionId: versionId,
          lastCompilation: {
            id: compiled.compilationId,
            hash: draft.documentHash,
            errorCount: compiled.errorCount,
          },
        },
        ctx.now,
      );
      if (!locked) throw stale('DRAFT_REVISION_STALE');

      ctx.emit({
        eventType: ProcedureSubmittedForReview.type,
        schemaVersion: ProcedureSubmittedForReview.schemaVersion,
        aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: versionId, revision: 1 },
        data: {
          procedureId: procedure.id,
          versionId,
          hash: candidateHash,
          effectiveFrom: requestedEffectiveFrom,
          reviewers,
        },
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: versionId },
        before: null,
        after: { state: 'IN_REVIEW', revision: 1 },
        refs: {
          procedureId: procedure.id as `prc_${string}`,
          procedureVersionId: versionId,
        },
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: draft.id },
        before: { state: 'OPEN', revision },
        after: { state: 'LOCKED_IN_REVIEW', revision: next },
        refs: { procedureId: procedure.id as `prc_${string}` },
      });
      return {
        result: {
          versionId: versionId,
          candidateHash,
          state: 'IN_REVIEW',
          reviewPolicy: policies.review,
          gateResults: gates,
        },
        revisions: {
          [`${PROCEDURE_VERSION_AGGREGATE}:${versionId}`]: 1,
          [`${PROCEDURE_DRAFT_AGGREGATE}:${draft.id}`]: next,
        },
      };
    },
  });
}
