import type { ColumnType } from 'kysely';
import type {
  Instant,
  SampleTourStep,
  SampleWorkspaceStatus,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { formatInstant } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';

/*
 * The sample module's tables (migration 0032) and the read-only views of other modules' rows the
 * sample workspace counts and the tour reads. Every read runs in the caller's tenant-bound
 * transaction, so RLS keeps it to that tenant.
 */

type SampleWorkspacesTable = {
  tenant_id: ColumnType<string, string, never>;
  sample_tenant_id: ColumnType<string, string, string>;
  status: ColumnType<'LOADING' | 'READY' | 'FAILED', string, string>;
  loaded_by: ColumnType<string, string, string>;
  loaded_at: ColumnType<Date | null, string | null, string | null>;
  retired_tenant_ids: ColumnType<string[], string[], string[]>;
  updated_at: ColumnType<Date, string, string>;
  revision: ColumnType<string, never, number>;
};

type SampleStateTable = {
  tenant_id: ColumnType<string, string, never>;
  sop_page_version: ColumnType<number, number, number>;
  source_id: ColumnType<string | null, never, string>;
  procedure_id: ColumnType<string | null, never, string>;
  broken_draft_id: ColumnType<string | null, never, string>;
  tour_from_seq: ColumnType<string | null, never, string>;
  created_at: ColumnType<Date, never, never>;
  updated_at: ColumnType<Date, never, string>;
  revision: ColumnType<string, never, number>;
};

type ReadOnly<T> = { [K in keyof T]: ColumnType<T[K], never, never> };

type SampleTables = {
  sample_workspaces: SampleWorkspacesTable;
  sample_workspace_state: SampleStateTable;
  sources: ReadOnly<{ id: string; tenant_id: string }>;
  source_snapshots: ReadOnly<{ id: string; tenant_id: string; source_version: string }>;
  procedures: ReadOnly<{ id: string; tenant_id: string }>;
  procedure_versions: ReadOnly<{ id: string; tenant_id: string }>;
  procedure_drafts: ReadOnly<{ id: string; tenant_id: string }>;
  execution_runs: ReadOnly<{
    id: string;
    tenant_id: string;
    decision_revision: string;
    obligation_revision: string;
  }>;
  step_executions: ReadOnly<{
    id: string;
    tenant_id: string;
    run_id: string;
    node_id: string;
    state: string;
    revision: string;
  }>;
  execution_obligations: ReadOnly<{
    id: string;
    tenant_id: string;
    run_id: string;
    obligation_key: string;
  }>;
  qualification_records: ReadOnly<{ id: string; tenant_id: string }>;
  'kernel.audit_events': ReadOnly<{
    tenant_id: string;
    seq: string;
    kind: string;
    principal_type: string;
    action: string;
    result: string;
    error_code: string | null;
    aggregate_id: string | null;
  }>;
};

const db = (tx: Tx) => moduleDb<SampleTables>(tx);

export type SampleWorkspacePointer = {
  readonly sampleTenantId: TenantId;
  readonly status: Exclude<SampleWorkspaceStatus, 'NONE'>;
  readonly loadedAt: Instant | null;
  readonly retired: readonly TenantId[];
  readonly updatedAt: Instant;
  readonly revision: number;
};

/** The live tenant's pointer, locked for update when `lock` is set. */
export async function readPointer(
  tx: Tx,
  tenantId: TenantId,
  options: { readonly lock?: boolean } = {},
): Promise<SampleWorkspacePointer | null> {
  let query = db(tx)
    .selectFrom('sample_workspaces')
    .select([
      'sample_tenant_id',
      'status',
      'loaded_at',
      'retired_tenant_ids',
      'updated_at',
      'revision',
    ])
    .where('tenant_id', '=', tenantId);
  if (options.lock === true) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  if (row === undefined) return null;
  return {
    sampleTenantId: row.sample_tenant_id as TenantId,
    status: row.status,
    loadedAt: row.loaded_at === null ? null : formatInstant(row.loaded_at),
    retired: row.retired_tenant_ids as TenantId[],
    updatedAt: formatInstant(row.updated_at),
    revision: Number(row.revision),
  };
}

/** Points the live tenant at a sample tenant being loaded; the previous one is retired. */
export async function pointAtLoading(
  tx: Tx,
  input: {
    readonly tenantId: TenantId;
    readonly sampleTenantId: TenantId;
    readonly loadedBy: string;
    readonly previous: SampleWorkspacePointer | null;
    readonly now: Instant;
  },
): Promise<void> {
  const { previous } = input;
  if (previous === null) {
    await db(tx)
      .insertInto('sample_workspaces')
      .values({
        tenant_id: input.tenantId,
        sample_tenant_id: input.sampleTenantId,
        status: 'LOADING',
        loaded_by: input.loadedBy,
        loaded_at: null,
        retired_tenant_ids: [],
        updated_at: input.now,
      })
      .execute();
    return;
  }
  await db(tx)
    .updateTable('sample_workspaces')
    .set({
      sample_tenant_id: input.sampleTenantId,
      status: 'LOADING',
      loaded_by: input.loadedBy,
      loaded_at: null,
      retired_tenant_ids: [...previous.retired, previous.sampleTenantId],
      updated_at: input.now,
      revision: previous.revision + 1,
    })
    .where('tenant_id', '=', input.tenantId)
    .execute();
}

/** Marks the pointer READY or FAILED, if it still names `sampleTenantId`. */
export async function finishLoading(
  tx: Tx,
  input: {
    readonly tenantId: TenantId;
    readonly sampleTenantId: TenantId;
    readonly status: 'READY' | 'FAILED';
    readonly now: Instant;
  },
): Promise<boolean> {
  const current = await readPointer(tx, input.tenantId, { lock: true });
  if (current?.sampleTenantId !== input.sampleTenantId) return false;
  await db(tx)
    .updateTable('sample_workspaces')
    .set({
      status: input.status,
      loaded_at: input.status === 'READY' ? input.now : null,
      updated_at: input.now,
      revision: current.revision + 1,
    })
    .where('tenant_id', '=', input.tenantId)
    .execute();
  return true;
}

export type SampleState = {
  readonly sopPageVersion: 1 | 2;
  readonly sourceId: string | null;
  readonly procedureId: string | null;
  readonly brokenDraftId: string | null;
  /** Audit rows with a higher seq were written after loading finished. */
  readonly tourFromSeq: string | null;
  readonly createdAt: Instant;
  readonly revision: number;
};

export async function createState(tx: Tx, tenantId: TenantId): Promise<void> {
  await db(tx)
    .insertInto('sample_workspace_state')
    .values({ tenant_id: tenantId, sop_page_version: 1 })
    .onConflict((oc) => oc.column('tenant_id').doNothing())
    .execute();
}

export async function readState(
  tx: Tx,
  tenantId: TenantId,
  options: { readonly lock?: boolean } = {},
): Promise<SampleState | null> {
  let query = db(tx)
    .selectFrom('sample_workspace_state')
    .selectAll()
    .where('tenant_id', '=', tenantId);
  if (options.lock === true) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  if (row === undefined) return null;
  return {
    sopPageVersion: row.sop_page_version === 2 ? 2 : 1,
    sourceId: row.source_id,
    procedureId: row.procedure_id,
    brokenDraftId: row.broken_draft_id,
    tourFromSeq: row.tour_from_seq,
    createdAt: formatInstant(row.created_at),
    revision: Number(row.revision),
  };
}

export async function updateState(
  tx: Tx,
  tenantId: TenantId,
  current: SampleState,
  change: {
    readonly sopPageVersion?: 1 | 2;
    readonly sourceId?: string;
    readonly procedureId?: string;
    readonly brokenDraftId?: string;
    readonly tourFromSeq?: string;
  },
  now: Instant,
): Promise<void> {
  await db(tx)
    .updateTable('sample_workspace_state')
    .set({
      ...(change.sopPageVersion === undefined ? {} : { sop_page_version: change.sopPageVersion }),
      ...(change.sourceId === undefined ? {} : { source_id: change.sourceId }),
      ...(change.procedureId === undefined ? {} : { procedure_id: change.procedureId }),
      ...(change.brokenDraftId === undefined ? {} : { broken_draft_id: change.brokenDraftId }),
      ...(change.tourFromSeq === undefined ? {} : { tour_from_seq: change.tourFromSeq }),
      updated_at: now,
      revision: current.revision + 1,
    })
    .where('tenant_id', '=', tenantId)
    .execute();
}

/** The newest audit position of the bound tenant, `'0'` when it has none. */
export async function latestAuditSeq(tx: Tx, tenantId: TenantId): Promise<string> {
  const row = await db(tx)
    .selectFrom('kernel.audit_events')
    .select((eb) => eb.fn.max('seq').as('seq'))
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  return row?.seq ?? '0';
}

export type SampleCounts = {
  readonly sources: number;
  readonly procedures: number;
  readonly procedureVersions: number;
  readonly drafts: number;
  readonly runs: number;
  readonly qualificationRecords: number;
};

export async function countSampleRows(tx: Tx, tenantId: TenantId): Promise<SampleCounts> {
  const count = async (
    table:
      | 'sources'
      | 'procedures'
      | 'procedure_versions'
      | 'procedure_drafts'
      | 'execution_runs'
      | 'qualification_records',
  ): Promise<number> => {
    const row = await db(tx)
      .selectFrom(table)
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    return Number(row?.n ?? 0);
  };
  return {
    sources: await count('sources'),
    procedures: await count('procedures'),
    procedureVersions: await count('procedure_versions'),
    drafts: await count('procedure_drafts'),
    runs: await count('execution_runs'),
    qualificationRecords: await count('qualification_records'),
  };
}

/**
 * Which tour steps the bound sample tenant's own records show done after loading finished (A3).
 * Step 6 (AI draft) is not judged here: see `aiDraftedProcedure`.
 */
export async function tourEvidence(
  tx: Tx,
  tenantId: TenantId,
  state: SampleState,
): Promise<ReadonlySet<SampleTourStep>> {
  const from = state.tourFromSeq ?? '0';
  const after = db(tx)
    .selectFrom('kernel.audit_events')
    .select(['kind', 'action', 'result', 'error_code', 'aggregate_id'])
    .where('tenant_id', '=', tenantId)
    .where('seq', '>', from)
    // What the person did in the app, not what an agent looked up for them.
    .where('principal_type', '=', 'USER')
    .where('action', 'in', [
      'getSourceClauses',
      'validateProcedure',
      'submitProcedureForReview',
      'recordQualificationDecision',
    ]);
  const rows = await after.execute();
  const done = new Set<SampleTourStep>();
  for (const row of rows) {
    if (row.action === 'getSourceClauses' && row.kind === 'READ') done.add('SEE_SOP_CLAUSES');
    if (
      (row.action === 'validateProcedure' || row.action === 'submitProcedureForReview') &&
      state.brokenDraftId !== null &&
      row.aggregate_id === state.brokenDraftId
    ) {
      done.add('WATCH_COMPILER_REFUSE');
    }
    if (row.action === 'recordQualificationDecision') {
      if (row.kind === 'REJECTION' && row.error_code === 'OBLIGATION_UNSATISFIED') {
        done.add('TRY_EARLY_DECISION');
      }
      if (row.kind === 'COMMAND' && row.result === 'SUCCEEDED') {
        done.add('RECORD_RESTRICTED_DECISION');
      }
    }
  }
  const revised = await db(tx)
    .selectFrom('source_snapshots')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('source_version', '>=', '2')
    .executeTakeFirst();
  if (revised !== undefined) done.add('IMPORT_SOP_REVISION');
  return done;
}

/** One step of a sample run, for the loader. */
export async function stepOf(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
  nodeId: string,
): Promise<{ readonly id: string; readonly state: string; readonly revision: number } | null> {
  const row = await db(tx)
    .selectFrom('step_executions')
    .select(['id', 'state', 'revision'])
    .where('tenant_id', '=', tenantId)
    .where('run_id', '=', runId)
    .where('node_id', '=', nodeId)
    .executeTakeFirst();
  return row === undefined ? null : { ...row, revision: Number(row.revision) };
}

export async function runRevisions(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
): Promise<{ readonly decisionRevision: number; readonly obligationRevision: number }> {
  const row = await db(tx)
    .selectFrom('execution_runs')
    .select(['decision_revision', 'obligation_revision'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', runId)
    .executeTakeFirstOrThrow();
  return {
    decisionRevision: Number(row.decision_revision),
    obligationRevision: Number(row.obligation_revision),
  };
}

export async function obligationOf(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
  key: string,
): Promise<string | null> {
  const row = await db(tx)
    .selectFrom('execution_obligations')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('run_id', '=', runId)
    .where('obligation_key', '=', key)
    .executeTakeFirst();
  return row?.id ?? null;
}
