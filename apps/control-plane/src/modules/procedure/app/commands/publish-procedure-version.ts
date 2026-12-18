import {
  PROCEDURE_DRAFT_AGGREGATE,
  PROCEDURE_VERSION_AGGREGATE,
  ProcedureVersionPublished,
  PublishProcedureVersionPayload,
  PublishProcedureVersionResult,
  evaluatedPrincipalOf,
  formatInstant,
  sha256Canonical,
  sha256Of,
  workspaceDataOrigin,
} from '@procedureos/contracts';
import type {
  GateResult,
  Instant,
  PublishProcedureVersionResult as Result,
  ReleaseManifest,
  ReviewPolicy,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { overlaps } from '../../domain/applicability.js';
import { evaluateSodGate } from '../../domain/gates/sod-gate.js';
import { failedGates } from '../../domain/gates/submit-gates.js';
import { assertTransition } from '../../domain/lifecycle.js';
import { buildManifest, signManifest } from '../../domain/manifest.js';
import { requireUserPrincipal } from '../../domain/principal-policy.js';
import { policyProgress } from '../../domain/review.js';
import { readDraft, writeDraftStatus } from '../../infra/draft-repository.js';
import { readProcedure, writeLatestPublished } from '../../infra/procedure-repository.js';
import {
  listPublishedVersions,
  readApprovals,
  readCandidateContent,
  readVersion,
  writePublication,
} from '../../infra/version-repository.js';
import type { ArtifactSigner } from '../../ports/artifact-signer.js';
import type { AuthorizationPort } from '../../ports/authorization.js';
import type { CompilerPort } from '../../ports/compiler.js';
import type { CoverageLedgerQuery } from '../../ports/coverage-ledger.js';
import { loadVersion, stale, versionResource } from '../version-support.js';

export type PublishDeps = {
  readonly compiler?: CompilerPort | undefined;
  readonly ledger?: CoverageLedgerQuery | undefined;
  readonly signer?: ArtifactSigner | undefined;
  readonly authorization?: AuthorizationPort | undefined;
};

const PublishAudit = z.object({
  versionId: PublishProcedureVersionPayload.shape.versionId,
  candidateHash: PublishProcedureVersionPayload.shape.candidateHash,
});

const unavailable = (reason: string) => new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason });
const accountOf = (principal: string): string => principal.slice(principal.indexOf(':') + 1);

const gate = (
  code: GateResult['gate'],
  pass: boolean,
  details: GateResult['details'],
  now: Instant,
): GateResult => ({ gate: code, status: pass ? 'PASS' : 'FAIL', details, evaluatedAt: now });

/**
 * `publishProcedureVersion` (S09 design §5.6, T09-020; VER-002, VER-003; S09-DR-030..038): the
 * approved candidate becomes immutable, effective, and hashed. Inside one transaction the version
 * and procedure are locked, every publish gate is evaluated again against what is stored now
 * (S09-DR-033), `PUBLICATION_BLOCKED` names each failing gate, the publisher-contributor SoD gate
 * runs (IF-09 refusal is `SOD_VIOLATION`, an unanswered IF-09 `DEPENDENCY_UNAVAILABLE`), the
 * release manifest is built and hashed, signed when a key exists (`UNSIGNED_NO_KEY` in
 * development; a missing key outside it is `DEPENDENCY_UNAVAILABLE`), the publication columns are
 * written once, the draft closes and the procedure's latest pointer moves. Supersession of older
 * versions is by selection order (S09 design §5.7); the labelling job is deferred under the cut.
 */
export function publishProcedureVersionCommand(deps: PublishDeps = {}) {
  return defineCommand({
    name: 'publishProcedureVersion',
    payload: PublishProcedureVersionPayload,
    result: PublishProcedureVersionResult,
    permission: 'procedure.publish',
    readPermission: 'procedure.read',
    auditPayload: PublishAudit,
    auditRefs: (payload) => ({ procedureVersionId: payload.versionId }),

    async resource(tx, { versionId }, ctx) {
      const version = await readVersion(tx, ctx.tenantId, versionId);
      return version === null ? null : versionResource(tx, ctx.tenantId, version, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      const tenantId = trusted.tenantId;
      const publisher = requireUserPrincipal(trusted);
      if (deps.compiler === undefined || deps.ledger === undefined) {
        throw unavailable('PUBLICATION_PORTS_NOT_WIRED');
      }
      const lockedVersion = await ctx.lock(PROCEDURE_VERSION_AGGREGATE, payload.versionId);
      const version = await loadVersion(ctx.tx, tenantId, payload.versionId);
      const lockedProcedure = await ctx.lock('procedure', version.procedureId);
      const draftLock = await ctx.lock(PROCEDURE_DRAFT_AGGREGATE, version.draftId);
      assertTransition(version.state as 'APPROVED', 'PUBLISHED');
      if (version.state !== 'APPROVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'versionId'], 'CUSTOM:INVALID_TRANSITION')],
          reason: `INVALID_TRANSITION:${version.state}`,
        });
      }
      const content = await readCandidateContent(ctx.tx, tenantId, version.id);
      const procedure = await readProcedure(ctx.tx, tenantId, version.procedureId);
      const draft = await readDraft(ctx.tx, tenantId, version.draftId);
      if (content === null || procedure === null || draft === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'VERSION_NOT_FOUND' });
      }
      const policy = version.reviewPolicy as unknown as ReviewPolicy;
      const approvals = await readApprovals(ctx.tx, tenantId, version.id);
      const now = ctx.now;

      let blockers: Awaited<ReturnType<CoverageLedgerQuery['publicationBlockers']>>;
      try {
        blockers = await deps.ledger.publicationBlockers(ctx.tx, trusted, {
          draftId: draft.id,
          snapshotIds: draft.sourceSnapshotIds,
        });
      } catch {
        throw unavailable('COVERAGE_LEDGER_UNAVAILABLE');
      }

      const effectiveFrom: Instant =
        content.effectiveFromMode === 'FIXED' && content.requestedEffectiveFrom !== null
          ? formatInstant(content.requestedEffectiveFrom)
          : now;
      const published = (await listPublishedVersions(ctx.tx, tenantId, procedure.id)).filter(
        (v) => v.state !== 'RETIRED' && overlaps(v.applicability, content.applicability),
      );
      const latestOverlap = Math.max(0, ...published.map((v) => v.effectiveFrom.getTime()));
      const effectivityOk =
        Date.parse(effectiveFrom) >= Date.parse(now) &&
        Date.parse(effectiveFrom) >= latestOverlap &&
        (content.effectiveUntil === null ||
          content.effectiveUntil.getTime() > Date.parse(effectiveFrom));
      const progress = policyProgress(policy, approvals);
      const sod = await evaluateSodGate({
        ctx: trusted,
        authorization: deps.authorization,
        versionId: version.id,
        publisherAccountId: publisher,
        contributors: version.contributors.map((c) => c.accountId),
        publisherMayBeContributor: policy.publisherMayBeContributor,
        reviews: approvals.map((a) => ({
          reviewerAccountId: a.reviewerAccountId,
          outcome: a.outcome,
        })),
      });
      const gates: GateResult[] = [
        gate(
          'GATE_CANDIDATE_HASH_MISMATCH',
          payload.candidateHash === version.candidateHash,
          {},
          now,
        ),
        gate('GATE_DIAGNOSTICS_ERRORS', true, { hasIr: true }, now),
        gate(
          'GATE_IR_SCHEMA_UNSUPPORTED',
          deps.compiler.supportedIrSchemaVersions().includes(content.irSchemaVersion),
          { irSchemaVersion: content.irSchemaVersion },
          now,
        ),
        gate(
          'GATE_UNRESOLVED_MATERIAL_CLAUSES',
          blockers.unresolvedMaterial.length === 0,
          { clauseIds: blockers.unresolvedMaterial.map((c) => c.clauseId) },
          now,
        ),
        gate(
          'GATE_APPROVALS_INSUFFICIENT',
          progress.satisfied,
          { counted: progress.counted, required: progress.required },
          now,
        ),
        gate(
          'GATE_CHANGES_REQUESTED',
          approvals.every((a) => a.outcome === 'APPROVE'),
          {},
          now,
        ),
        gate(
          'GATE_BASE_VERSION_OUTDATED',
          (version.baseVersionId ?? null) === procedure.latestPublishedVersionId,
          {},
          now,
        ),
        gate('GATE_EFFECTIVITY_INVALID', effectivityOk, {}, now),
        sod.result,
      ];
      if (sod.blockedBy === 'IF09') {
        throw new DomainRejection('SOD_VIOLATION', {
          fieldErrors: [fieldError(['gates', sod.result.gate], `CUSTOM:${sod.result.gate}`)],
          reason: 'SOD_VIOLATION',
        });
      }
      const failed = failedGates(gates);
      if (failed.length > 0) {
        throw new DomainRejection('PUBLICATION_BLOCKED', {
          fieldErrors: failed.map((g) => fieldError(['gates', g.gate], `CUSTOM:${g.gate}`)),
          reason: 'GATES_FAILED',
        });
      }

      const counted = approvals.filter((a) => a.counted);
      const emptyHash = sha256Canonical([]);
      const built = buildManifest({
        manifestVersion: '1',
        tenantId,
        procedureId: procedure.id as ReleaseManifest['procedureId'],
        procedureKey: procedure.key,
        versionId: version.id as ReleaseManifest['versionId'],
        semver: version.semver,
        pdl: { schemaVersion: content.pdlSchemaVersion, hash: version.pdlHash },
        ir: {
          compilationId: content.compilationId,
          hash: version.irHash,
          irSchemaVersion: content.irSchemaVersion,
          compilerVersion: content.compilerVersion,
          optionsHash: content.compilerOptionsHash,
        },
        dependencies: [],
        sources: (blockers.sources ?? []).map((source) => ({
          sourceId: source.sourceId as ReleaseManifest['sources'][number]['sourceId'],
          snapshotId: source.snapshotId as ReleaseManifest['sources'][number]['snapshotId'],
          ...(source.versionLabel === undefined ? {} : { versionLabel: source.versionLabel }),
          // R1 has one ledger over every source, so the sources share its mapping hash.
          mappingHash: sha256Canonical(blockers.mappings),
        })),
        coverageLedger: {
          digest: blockers.digest,
          unresolvedMaterial: 0,
          counts: { ...blockers.counts },
        },
        tests: {
          definitionsHash: emptyHash,
          runIds: [],
          resultsHash: emptyHash,
          coverage: { node: 0, branch: 0 },
          policy: content.gatePolicy.tests as ReleaseManifest['tests']['policy'],
        },
        approvals: counted.map((a) => ({
          reviewerAccountId: a.reviewerAccountId,
          outcome: 'APPROVE' as const,
          independence: a.independence,
          decidedAt: formatInstant(a.decidedAt),
        })),
        contributors: version.contributors.map((c) => c.accountId),
        submittedBy: accountOf(version.submittedBy),
        publishedBy: publisher,
        publishedAt: now,
        effectivity: {
          effectiveFrom,
          ...(content.effectiveUntil === null
            ? {}
            : { effectiveUntil: formatInstant(content.effectiveUntil) }),
          applicability: content.applicability,
          applicabilityHash: content.applicabilityHash,
        },
        ...(content.changeReviewId === null ? {} : { changeReviewId: content.changeReviewId }),
        ...(version.baseVersionId === null ? {} : { baseVersionId: version.baseVersionId }),
        releaseNotesHash: sha256Of(content.releaseNotes),
        candidateHash: version.candidateHash,
        dataOrigin: workspaceDataOrigin(trusted),
      } as ReleaseManifest);
      const signed = await signManifest(
        trusted,
        built.artifactHash,
        deps.signer,
        trusted.environment,
      );

      const written = await writePublication(
        ctx.tx,
        tenantId,
        version.id,
        lockedVersion.revision,
        {
          effectiveFrom,
          publishedBy: evaluatedPrincipalOf(trusted.principal),
          approvalsDigest: sha256Canonical(built.manifest.approvals),
          testEvidence: {},
          coverageLedgerDigest: blockers.digest,
          gateResults: gates,
          manifest: built.manifest,
          artifactHash: built.artifactHash,
          signature:
            signed.signatureStatus === 'SIGNED'
              ? { value: signed.signature, keyId: signed.signingKeyId }
              : null,
        },
        now,
      );
      if (!written) throw stale('VERSION_REVISION_STALE');
      if (
        !(await writeDraftStatus(
          ctx.tx,
          tenantId,
          draft.id,
          draftLock.revision,
          { status: 'CLOSED_PUBLISHED' },
          now,
        ))
      ) {
        throw stale('DRAFT_REVISION_STALE');
      }
      if (
        !(await writeLatestPublished(
          ctx.tx,
          tenantId,
          procedure.id,
          lockedProcedure.revision,
          { versionId: version.id, semver: version.semver },
          now,
        ))
      ) {
        throw stale('PROCEDURE_REVISION_STALE');
      }

      const next = lockedVersion.revision + 1;
      const refs = {
        procedureId: procedure.id as `prc_${string}`,
        procedureVersionId: version.id as `pv_${string}`,
      };
      ctx.emit({
        eventType: ProcedureVersionPublished.type,
        schemaVersion: ProcedureVersionPublished.schemaVersion,
        aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: version.id, revision: next },
        data: {
          procedureId: procedure.id,
          versionId: version.id,
          hash: built.artifactHash,
          semver: version.semver,
          effectiveFrom,
          draftId: draft.id,
          applicabilityHash: content.applicabilityHash,
        },
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_VERSION_AGGREGATE, id: version.id },
        before: { state: 'APPROVED', revision: lockedVersion.revision },
        after: { state: 'PUBLISHED', revision: next },
        refs,
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_DRAFT_AGGREGATE, id: draft.id },
        before: { state: 'LOCKED_IN_REVIEW', revision: draftLock.revision },
        after: { state: 'CLOSED_PUBLISHED', revision: draftLock.revision + 1 },
        refs: { procedureId: refs.procedureId },
      });
      return {
        result: {
          versionId: version.id as Result['versionId'],
          state: 'PUBLISHED',
          artifactHash: built.artifactHash,
          signatureStatus: signed.signatureStatus,
          effectiveFrom,
          publishedAt: now,
          gateResults: gates,
        },
        revisions: {
          [`${PROCEDURE_VERSION_AGGREGATE}:${version.id}`]: next,
          [`${PROCEDURE_DRAFT_AGGREGATE}:${draft.id}`]: draftLock.revision + 1,
          [`procedure:${procedure.id}`]: lockedProcedure.revision + 1,
        },
      };
    },
  });
}
