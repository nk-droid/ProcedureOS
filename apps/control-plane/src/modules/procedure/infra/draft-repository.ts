import type { DraftContributor, Instant, SaveKind, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { DraftStatus, ProcedureTables } from './schema.js';

/* `procedure_drafts` and its revisions (T09-007). Every statement names the tenant (S02-DR-054). */

const db = (tx: Tx) => moduleDb<ProcedureTables>(tx);

export type StoredDraft = {
  readonly id: string;
  readonly procedureId: string;
  readonly status: DraftStatus;
  readonly origin: string;
  readonly baseVersionId: string | null;
  readonly document: Record<string, unknown>;
  readonly documentHash: string;
  readonly yamlText: string | null;
  readonly yamlValid: boolean;
  readonly schemaVersion: string;
  readonly nodeCount: number;
  readonly lastCompilationId: string | null;
  readonly lastCompilationHash: string | null;
  readonly lastCompilationErrorCount: number | null;
  readonly contributors: readonly DraftContributor[];
  readonly sourceSnapshotIds: readonly string[];
  readonly currentCandidateVersionId: string | null;
  readonly updatedAt: Date;
  readonly revision: number;
};

const COLUMNS = [
  'id',
  'procedure_id',
  'status',
  'origin',
  'base_version_id',
  'document',
  'document_hash',
  'yaml_text',
  'yaml_valid',
  'schema_version',
  'node_count',
  'last_compilation_id',
  'last_compilation_hash',
  'last_compilation_error_count',
  'contributors',
  'source_snapshot_ids',
  'current_candidate_version_id',
  'updated_at',
  'revision',
] as const;

export async function readDraft(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredDraft | null> {
  const row = await db(tx)
    .selectFrom('procedure_drafts')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (row === undefined) return null;
  return {
    id: row.id,
    procedureId: row.procedure_id,
    status: row.status,
    origin: row.origin,
    baseVersionId: row.base_version_id,
    document: row.document,
    documentHash: row.document_hash,
    yamlText: row.yaml_text,
    yamlValid: row.yaml_valid,
    schemaVersion: row.schema_version,
    nodeCount: row.node_count,
    lastCompilationId: row.last_compilation_id,
    lastCompilationHash: row.last_compilation_hash,
    lastCompilationErrorCount: row.last_compilation_error_count,
    contributors: row.contributors as DraftContributor[],
    sourceSnapshotIds: row.source_snapshot_ids,
    currentCandidateVersionId: row.current_candidate_version_id,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

/** The procedure's drafts still open, for the five-draft limit (E-03); call under its lock. */
export async function countOpenDrafts(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<number> {
  const row = await db(tx)
    .selectFrom('procedure_drafts')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .where('status', '=', 'OPEN')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export type OpenDraft = Pick<
  StoredDraft,
  'id' | 'origin' | 'baseVersionId' | 'nodeCount' | 'contributors' | 'updatedAt' | 'revision'
>;

/** The procedure's drafts still open, last edited first. */
export async function listOpenDrafts(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<OpenDraft[]> {
  const rows = await db(tx)
    .selectFrom('procedure_drafts')
    .select([
      'id',
      'origin',
      'base_version_id',
      'node_count',
      'contributors',
      'updated_at',
      'revision',
    ])
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .where('status', '=', 'OPEN')
    .orderBy('updated_at', 'desc')
    .orderBy('id', 'desc')
    .limit(50)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    origin: row.origin,
    baseVersionId: row.base_version_id,
    nodeCount: row.node_count,
    contributors: row.contributors as DraftContributor[],
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  }));
}

export type NewDraft = {
  readonly id: string;
  readonly procedureId: string;
  readonly origin: string;
  readonly originRef: string | null;
  readonly baseVersionId: string | null;
  readonly document: Record<string, unknown>;
  readonly documentHash: string;
  readonly yamlText: string | null;
  readonly schemaVersion: string;
  readonly nodeCount: number;
  readonly contributors: readonly DraftContributor[];
  readonly savedBy: string;
  readonly now: Instant;
};

export async function insertDraft(tx: Tx, tenantId: TenantId, row: NewDraft): Promise<void> {
  await db(tx)
    .insertInto('procedure_drafts')
    .values({
      id: row.id,
      tenant_id: tenantId,
      procedure_id: row.procedureId,
      origin: row.origin,
      origin_ref: row.originRef,
      base_version_id: row.baseVersionId,
      document: JSON.stringify(row.document),
      document_hash: row.documentHash,
      yaml_text: row.yamlText,
      yaml_valid: true,
      schema_version: row.schemaVersion,
      node_count: row.nodeCount,
      contributors: JSON.stringify(row.contributors),
      source_snapshot_ids: [],
      last_saved_by: row.savedBy,
      last_save_kind: 'EXPLICIT',
      last_idempotency_key: null,
      current_candidate_version_id: null,
      last_compilation_id: null,
      last_compilation_hash: null,
      last_compilation_error_count: null,
      status: 'OPEN',
      created_at: row.now,
      updated_at: row.now,
    })
    .execute();
}

export type DraftSave = {
  readonly document: Record<string, unknown>;
  readonly documentHash: string;
  readonly yamlText: string | null;
  readonly yamlValid: boolean;
  readonly schemaVersion: string;
  readonly nodeCount: number;
  readonly contributors: readonly DraftContributor[];
  readonly sourceSnapshotIds: readonly string[] | undefined;
  readonly savedBy: string;
  readonly saveKind: SaveKind;
};

/** Writes a save to an `OPEN` draft locked at `revision`; `false` when it is no longer there. */
export async function writeDraftSave(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  save: DraftSave,
  now: Instant,
): Promise<boolean> {
  const result = await db(tx)
    .updateTable('procedure_drafts')
    .set({
      document: JSON.stringify(save.document),
      document_hash: save.documentHash,
      yaml_text: save.yamlText,
      yaml_valid: save.yamlValid,
      schema_version: save.schemaVersion,
      node_count: save.nodeCount,
      contributors: JSON.stringify(save.contributors),
      ...(save.sourceSnapshotIds === undefined
        ? {}
        : { source_snapshot_ids: [...save.sourceSnapshotIds] }),
      last_saved_by: save.savedBy,
      last_save_kind: save.saveKind,
      updated_at: now,
      revision: String(revision + 1),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('status', '=', 'OPEN')
    .where('revision', '=', String(revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Moves a draft to `status` (abandon, lock for review, close); `false` on a stale revision. */
export async function writeDraftStatus(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  change: {
    readonly status: DraftStatus;
    readonly candidateVersionId?: string | null;
    readonly lastCompilation?: {
      readonly id: string;
      readonly hash: string;
      readonly errorCount: number;
    };
  },
  now: Instant,
): Promise<boolean> {
  const result = await db(tx)
    .updateTable('procedure_drafts')
    .set({
      status: change.status,
      ...(change.candidateVersionId === undefined
        ? {}
        : { current_candidate_version_id: change.candidateVersionId }),
      ...(change.lastCompilation === undefined
        ? {}
        : {
            last_compilation_id: change.lastCompilation.id,
            last_compilation_hash: change.lastCompilation.hash,
            last_compilation_error_count: change.lastCompilation.errorCount,
          }),
      updated_at: now,
      revision: String(revision + 1),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('revision', '=', String(revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

export async function insertDraftRevision(
  tx: Tx,
  tenantId: TenantId,
  row: {
    readonly id: string;
    readonly draftId: string;
    readonly draftRevision: number;
    readonly kind: string;
    readonly document: Record<string, unknown>;
    readonly documentHash: string;
    readonly yamlText: string | null;
    readonly savedBy: string;
    readonly editSessionId: string | null;
    readonly now: Instant;
  },
): Promise<void> {
  await db(tx)
    .insertInto('procedure_draft_revisions')
    .values({
      id: row.id,
      tenant_id: tenantId,
      draft_id: row.draftId,
      draft_revision: row.draftRevision,
      kind: row.kind,
      document: JSON.stringify(row.document),
      document_hash: row.documentHash,
      yaml_text: row.yamlText,
      saved_by: row.savedBy,
      edit_session_id: row.editSessionId,
      created_at: row.now,
    })
    .execute();
}
