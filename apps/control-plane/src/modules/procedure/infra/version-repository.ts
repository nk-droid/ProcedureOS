import type { ApplicabilityCondition, Instant, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { ProcedureTables } from './schema.js';
import { guardVersionWrite } from './version-errors.js';

/*
 * `procedure_versions`, reviews and approvals (T09-013, T09-014). Content columns are written once,
 * at insert; the trigger of migration 0021 refuses any later change, and `guardVersionWrite` turns
 * its P0901 into `VERSION_IMMUTABLE`.
 */

const db = (tx: Tx) => moduleDb<ProcedureTables>(tx);

export type StoredVersion = {
  readonly id: string;
  readonly procedureId: string;
  readonly procedureKey: string;
  readonly semver: string;
  readonly state: string;
  readonly draftId: string;
  readonly baseVersionId: string | null;
  readonly candidateHash: string;
  readonly pdlHash: string;
  readonly irHash: string;
  readonly reviewPolicy: Record<string, unknown>;
  readonly contributors: readonly { accountId: string }[];
  readonly submittedBy: string;
  readonly submittedAt: Date;
  readonly revision: number;
};

const COLUMNS = [
  'id',
  'procedure_id',
  'procedure_key',
  'semver',
  'state',
  'draft_id',
  'base_version_id',
  'candidate_hash',
  'pdl_hash',
  'ir_hash',
  'review_policy',
  'contributors',
  'submitted_by',
  'submitted_at',
  'revision',
] as const;

export async function readVersion(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredVersion | null> {
  const row = await db(tx)
    .selectFrom('procedure_versions')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (row === undefined) return null;
  return {
    id: row.id,
    procedureId: row.procedure_id,
    procedureKey: row.procedure_key,
    semver: row.semver,
    state: row.state,
    draftId: row.draft_id,
    baseVersionId: row.base_version_id,
    candidateHash: row.candidate_hash,
    pdlHash: row.pdl_hash,
    irHash: row.ir_hash,
    reviewPolicy: row.review_policy as Record<string, unknown>,
    contributors: row.contributors as { accountId: string }[],
    submittedBy: row.submitted_by,
    submittedAt: row.submitted_at,
    revision: Number(row.revision),
  };
}

/** Whether the version belongs to the procedure (a draft's base must). */
export async function versionBelongsTo(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
  procedureId: string,
): Promise<boolean> {
  const row = await db(tx)
    .selectFrom('procedure_versions')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', versionId)
    .where('procedure_id', '=', procedureId)
    .executeTakeFirst();
  return row !== undefined;
}

/** The semvers the procedure has used, in any state: a candidate must beat every one. */
export async function usedSemvers(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<string[]> {
  const rows = await db(tx)
    .selectFrom('procedure_versions')
    .select('semver')
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .execute();
  return rows.map((r) => r.semver);
}

export type NewVersion = {
  readonly id: string;
  readonly procedureId: string;
  readonly procedureKey: string;
  readonly semver: string;
  readonly semverSort: readonly [number, number, number];
  readonly draftId: string;
  readonly draftRevision: number;
  readonly baseVersionId: string | null;
  readonly pdlDocument: Record<string, unknown>;
  readonly pdlHash: string;
  readonly pdlSchemaVersion: string;
  readonly yamlText: string | null;
  readonly compilationId: string;
  readonly ir: unknown;
  readonly irHash: string;
  readonly irSchemaVersion: string;
  readonly compilerVersion: string;
  readonly compilerOptionsHash: string;
  readonly candidateHash: string;
  readonly releaseNotes: string;
  readonly effectiveFromMode: 'AT_PUBLICATION' | 'FIXED';
  readonly requestedEffectiveFrom: string | null;
  readonly effectiveUntil: string | null;
  readonly applicability: unknown;
  readonly applicabilityHash: string;
  readonly reviewPolicy: unknown;
  readonly gatePolicy: unknown;
  readonly changeReviewId: string | null;
  readonly contributors: readonly unknown[];
  readonly submittedBy: string;
  readonly now: Instant;
};

/** Inserts the candidate `IN_REVIEW`; `false` when the procedure already has the semver. */
export async function insertVersion(tx: Tx, tenantId: TenantId, row: NewVersion): Promise<boolean> {
  const inserted = await db(tx)
    .insertInto('procedure_versions')
    .values({
      id: row.id,
      tenant_id: tenantId,
      procedure_id: row.procedureId,
      procedure_key: row.procedureKey,
      semver: row.semver,
      semver_sort: `{${row.semverSort.join(',')}}`,
      state: 'IN_REVIEW',
      draft_id: row.draftId,
      draft_revision: row.draftRevision,
      base_version_id: row.baseVersionId,
      pdl_document: JSON.stringify(row.pdlDocument),
      pdl_hash: row.pdlHash,
      pdl_schema_version: row.pdlSchemaVersion,
      yaml_text: row.yamlText,
      compilation_id: row.compilationId,
      ir: JSON.stringify(row.ir),
      ir_hash: row.irHash,
      ir_schema_version: row.irSchemaVersion,
      compiler_version: row.compilerVersion,
      compiler_options_hash: row.compilerOptionsHash,
      candidate_hash: row.candidateHash,
      release_notes: row.releaseNotes,
      effective_from_mode: row.effectiveFromMode,
      requested_effective_from: row.requestedEffectiveFrom,
      effective_until: row.effectiveUntil,
      applicability: JSON.stringify(row.applicability),
      applicability_hash: row.applicabilityHash,
      review_policy: JSON.stringify(row.reviewPolicy),
      gate_policy: JSON.stringify(row.gatePolicy),
      change_review_id: row.changeReviewId,
      contributors: JSON.stringify(row.contributors),
      submitted_by: row.submittedBy,
      submitted_at: row.now,
      updated_at: row.now,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'procedure_id', 'semver']).doNothing())
    .returning('id')
    .executeTakeFirst();
  return inserted !== undefined;
}

/** A lifecycle move of a version locked at `revision`; `false` on a stale revision. */
export async function writeVersionState(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  change: {
    readonly state: string;
    readonly returnedReason?: string;
    readonly approvedAt?: Instant;
  },
  now: Instant,
): Promise<boolean> {
  const result = await guardVersionWrite(() =>
    db(tx)
      .updateTable('procedure_versions')
      .set({
        state: change.state,
        ...(change.returnedReason === undefined ? {} : { returned_reason: change.returnedReason }),
        ...(change.approvedAt === undefined ? {} : { approved_at: change.approvedAt }),
        updated_at: now,
        revision: String(revision + 1),
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .where('revision', '=', String(revision))
      .executeTakeFirst(),
  );
  return result.numUpdatedRows === 1n;
}

export type StoredReview = {
  readonly id: string;
  readonly reviewerAccountId: string;
  readonly status: string;
  readonly candidateHash: string;
  readonly decisionApprovalId: string | null;
  readonly revision: number;
};

export async function readReviews(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
): Promise<StoredReview[]> {
  const rows = await db(tx)
    .selectFrom('procedure_reviews')
    .select([
      'id',
      'reviewer_account_id',
      'status',
      'candidate_hash',
      'decision_approval_id',
      'revision',
    ])
    .where('tenant_id', '=', tenantId)
    .where('version_id', '=', versionId)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    reviewerAccountId: r.reviewer_account_id,
    status: r.status,
    candidateHash: r.candidate_hash,
    decisionApprovalId: r.decision_approval_id,
    revision: Number(r.revision),
  }));
}

export async function insertReview(
  tx: Tx,
  tenantId: TenantId,
  row: {
    readonly id: string;
    readonly versionId: string;
    readonly reviewerAccountId: string;
    readonly requestedBy: string | null;
    readonly candidateHash: string;
    readonly now: Instant;
  },
): Promise<void> {
  await db(tx)
    .insertInto('procedure_reviews')
    .values({
      id: row.id,
      tenant_id: tenantId,
      version_id: row.versionId,
      reviewer_account_id: row.reviewerAccountId,
      requested_by: row.requestedBy,
      candidate_hash: row.candidateHash,
      status: 'PENDING',
      annotations: '[]',
      updated_at: row.now,
    })
    .execute();
}

export type StoredApproval = {
  readonly id: string;
  readonly reviewerAccountId: string;
  readonly outcome: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
  readonly independence: 'INDEPENDENT' | 'CONTRIBUTOR';
  readonly counted: boolean;
  readonly reviewerRoleKeys: readonly string[];
  readonly decidedAt: Date;
};

export async function readApprovals(
  tx: Tx,
  tenantId: TenantId,
  versionId: string,
): Promise<StoredApproval[]> {
  const rows = await db(tx)
    .selectFrom('procedure_approvals')
    .select([
      'id',
      'reviewer_account_id',
      'outcome',
      'independence',
      'counted',
      'reviewer_role_keys',
      'decided_at',
    ])
    .where('tenant_id', '=', tenantId)
    .where('version_id', '=', versionId)
    .execute();
  return rows.map((r) => ({
    id: r.id,
    reviewerAccountId: r.reviewer_account_id,
    outcome: r.outcome,
    independence: r.independence,
    counted: r.counted,
    reviewerRoleKeys: r.reviewer_role_keys,
    decidedAt: r.decided_at,
  }));
}

export async function insertApproval(
  tx: Tx,
  tenantId: TenantId,
  row: {
    readonly id: string;
    readonly versionId: string;
    readonly reviewId: string;
    readonly reviewerAccountId: string;
    readonly outcome: 'APPROVE' | 'REJECT' | 'REQUEST_CHANGES';
    readonly candidateHash: string;
    readonly rationale: string | null;
    readonly independence: 'INDEPENDENT' | 'CONTRIBUTOR';
    readonly counted: boolean;
    readonly reviewerRoleKeys: readonly string[];
    readonly authzDecisionId: string;
    readonly authzPolicyVersion: string;
    readonly now: Instant;
  },
): Promise<void> {
  await db(tx)
    .insertInto('procedure_approvals')
    .values({
      id: row.id,
      tenant_id: tenantId,
      version_id: row.versionId,
      review_id: row.reviewId,
      reviewer_account_id: row.reviewerAccountId,
      outcome: row.outcome,
      candidate_hash: row.candidateHash,
      rationale: row.rationale,
      independence: row.independence,
      counted: row.counted,
      reviewer_role_keys: [...row.reviewerRoleKeys],
      authz_decision_id: row.authzDecisionId,
      authz_policy_version: row.authzPolicyVersion,
      decided_at: row.now,
    })
    .execute();
}

/** Marks a review `DECIDED` by `approvalId`, or `WITHDRAWN`; `false` on a stale revision. */
export async function writeReviewStatus(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  change: {
    readonly status: 'DECIDED' | 'WITHDRAWN';
    readonly approvalId?: string;
    readonly annotations?: readonly unknown[];
  },
  now: Instant,
): Promise<boolean> {
  const result = await db(tx)
    .updateTable('procedure_reviews')
    .set({
      status: change.status,
      ...(change.approvalId === undefined ? {} : { decision_approval_id: change.approvalId }),
      ...(change.annotations === undefined
        ? {}
        : { annotations: JSON.stringify(change.annotations) }),
      updated_at: now,
      revision: String(revision + 1),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('revision', '=', String(revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** What publication builds the manifest from: the candidate as stored at submission. */
export type CandidateContent = {
  readonly pdlSchemaVersion: string;
  readonly compilationId: string;
  readonly irSchemaVersion: string;
  readonly compilerVersion: string;
  readonly compilerOptionsHash: string;
  readonly applicability: ApplicabilityCondition;
  readonly applicabilityHash: string;
  readonly releaseNotes: string;
  readonly effectiveFromMode: 'AT_PUBLICATION' | 'FIXED';
  readonly requestedEffectiveFrom: Date | null;
  readonly effectiveUntil: Date | null;
  readonly changeReviewId: string | null;
  readonly gatePolicy: { readonly tests?: unknown };
};

export async function readCandidateContent(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<CandidateContent | null> {
  const r = await db(tx)
    .selectFrom('procedure_versions')
    .select([
      'pdl_schema_version',
      'compilation_id',
      'ir_schema_version',
      'compiler_version',
      'compiler_options_hash',
      'applicability',
      'applicability_hash',
      'release_notes',
      'effective_from_mode',
      'requested_effective_from',
      'effective_until',
      'change_review_id',
      'gate_policy',
    ])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (r === undefined) return null;
  return {
    pdlSchemaVersion: r.pdl_schema_version,
    compilationId: r.compilation_id,
    irSchemaVersion: r.ir_schema_version,
    compilerVersion: r.compiler_version,
    compilerOptionsHash: r.compiler_options_hash,
    applicability: r.applicability as ApplicabilityCondition,
    applicabilityHash: r.applicability_hash,
    releaseNotes: r.release_notes,
    effectiveFromMode: r.effective_from_mode,
    requestedEffectiveFrom: r.requested_effective_from,
    effectiveUntil: r.effective_until,
    changeReviewId: r.change_review_id,
    gatePolicy: r.gate_policy as { tests?: unknown },
  };
}

export type PublishedRow = {
  readonly id: string;
  readonly semver: string;
  readonly state: string;
  readonly semverSort: readonly [number, number, number];
  readonly effectiveFrom: Date;
  readonly effectiveUntil: Date | null;
  readonly applicability: ApplicabilityCondition;
  readonly applicabilityHash: string;
  readonly artifactHash: string;
  readonly irHash: string;
};

/** Versions with a publication record, in any later state; the selection index serves this. */
export async function listPublishedVersions(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<PublishedRow[]> {
  const rows = await db(tx)
    .selectFrom('procedure_versions')
    .select([
      'id',
      'semver',
      'state',
      'semver_sort',
      'effective_from',
      'effective_until',
      'applicability',
      'applicability_hash',
      'artifact_hash',
      'ir_hash',
    ])
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .where('effective_from', 'is not', null)
    .where('state', 'in', ['PUBLISHED', 'SUPERSEDED', 'SUSPENDED', 'RETIRED'])
    .execute();
  return rows.map((r) => ({
    id: r.id,
    semver: r.semver,
    state: r.state,
    semverSort: parseSort(r.semver_sort),
    effectiveFrom: r.effective_from as unknown as Date,
    effectiveUntil: r.effective_until,
    applicability: r.applicability as ApplicabilityCondition,
    applicabilityHash: r.applicability_hash,
    artifactHash: r.artifact_hash ?? '',
    irHash: r.ir_hash,
  }));
}

/** node-postgres returns `integer[]` as an array; tolerate its text form too. */
function parseSort(value: unknown): [number, number, number] {
  const parts = Array.isArray(value)
    ? value.map(Number)
    : String(value).replace(/[{}]/g, '').split(',').map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export type Publication = {
  readonly effectiveFrom: Instant;
  readonly publishedBy: string;
  readonly approvalsDigest: string;
  readonly testEvidence: unknown;
  readonly coverageLedgerDigest: string;
  readonly gateResults: unknown;
  readonly manifest: unknown;
  readonly artifactHash: string;
  readonly signature: { readonly value: string; readonly keyId: string } | null;
};

/** `APPROVED → PUBLISHED` with every publication column in one statement; `false` if stale. */
export async function writePublication(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  p: Publication,
  now: Instant,
): Promise<boolean> {
  const result = await guardVersionWrite(() =>
    db(tx)
      .updateTable('procedure_versions')
      .set({
        state: 'PUBLISHED',
        effective_from: p.effectiveFrom,
        published_at: now,
        published_by: p.publishedBy,
        approvals_digest: p.approvalsDigest,
        test_evidence: JSON.stringify(p.testEvidence),
        coverage_ledger_digest: p.coverageLedgerDigest,
        gate_results: JSON.stringify(p.gateResults),
        artifact_manifest: JSON.stringify(p.manifest),
        artifact_hash: p.artifactHash,
        signature_status: p.signature === null ? 'UNSIGNED_NO_KEY' : 'SIGNED',
        ...(p.signature === null
          ? {}
          : { signature: p.signature.value, signing_key_id: p.signature.keyId }),
        updated_at: now,
        revision: String(revision + 1),
      })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .where('revision', '=', String(revision))
      .executeTakeFirst(),
  );
  return result.numUpdatedRows === 1n;
}

export async function readPublication(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<{
  artifactHash: string;
  manifest: unknown;
  signatureStatus: string;
  irHash: string;
} | null> {
  const r = await db(tx)
    .selectFrom('procedure_versions')
    .select(['artifact_hash', 'artifact_manifest', 'signature_status', 'ir_hash'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (r === undefined || r.artifact_hash === null) return null;
  return {
    artifactHash: r.artifact_hash,
    manifest: r.artifact_manifest,
    signatureStatus: r.signature_status ?? 'UNSIGNED_NO_KEY',
    irHash: r.ir_hash,
  };
}

/** A published version's artifact columns, as IF-25 `getArtifact` serves them. */
export type ArtifactRow = {
  readonly tenantId: TenantId;
  readonly state: string;
  readonly compilationId: string;
  readonly irHash: string;
  readonly artifactHash: string;
  readonly manifest: unknown;
  readonly signatureStatus: string;
};

/**
 * The artifact columns of a published version (`null` before publication or when absent). With
 * `tenantId` the row is also filtered by tenant; without it the transaction's tenant RLS alone
 * scopes the read (the runtime's context-free IR source, which runs in a tenant transaction).
 */
export async function readArtifactRow(
  tx: Tx,
  tenantId: TenantId | null,
  id: string,
): Promise<ArtifactRow | null> {
  let query = db(tx)
    .selectFrom('procedure_versions')
    .select([
      'tenant_id',
      'state',
      'compilation_id',
      'ir_hash',
      'artifact_hash',
      'artifact_manifest',
      'signature_status',
    ])
    .where('id', '=', id);
  if (tenantId !== null) query = query.where('tenant_id', '=', tenantId);
  const r = await query.executeTakeFirst();
  if (r === undefined || r.artifact_hash === null || r.artifact_manifest === null) return null;
  return {
    tenantId: r.tenant_id as TenantId,
    state: r.state,
    compilationId: r.compilation_id,
    irHash: r.ir_hash,
    artifactHash: r.artifact_hash,
    manifest: r.artifact_manifest,
    signatureStatus: r.signature_status ?? 'UNSIGNED_NO_KEY',
  };
}

/** A version's PDL document as stored (`null` when the version does not exist). */
export async function readPdlDocument(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<Record<string, unknown> | null> {
  const r = await db(tx)
    .selectFrom('procedure_versions')
    .select('pdl_document')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return r === undefined ? null : r.pdl_document;
}

/** Every published version's manifest in the tenant, for `listDependents`. */
export async function listPublishedManifests(
  tx: Tx,
  tenantId: TenantId,
): Promise<{ readonly id: string; readonly manifest: unknown }[]> {
  const rows = await db(tx)
    .selectFrom('procedure_versions')
    .select(['id', 'artifact_manifest'])
    .where('tenant_id', '=', tenantId)
    .where('artifact_hash', 'is not', null)
    .orderBy('id')
    .execute();
  return rows.map((r) => ({ id: r.id, manifest: r.artifact_manifest }));
}

/** Takes a `FOR SHARE` lock on the governing version so a concurrent suspension serializes (E-17). */
export async function lockVersionShared(tx: Tx, tenantId: TenantId, id: string): Promise<void> {
  await db(tx)
    .selectFrom('procedure_versions')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .forShare()
    .execute();
}
