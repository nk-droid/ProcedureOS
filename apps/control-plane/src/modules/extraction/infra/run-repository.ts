import type {
  DraftingFallbackReason,
  DraftingKind,
  DraftingMode,
  DraftingRunStatus,
  DraftingStage,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type { ExtractionRunsTable, ExtractionTables } from './schema.js';

/* `extraction_runs` and `extraction_ai_usage` (migration 0031). Every statement names the tenant. */

const db = (tx: Tx) => moduleDb<ExtractionTables>(tx);

export const EXTRACTION_RUN_AGGREGATE = 'extraction_run';

export type RunRow = Selectable<ExtractionRunsTable>;

export type NewRun = {
  readonly id: string;
  readonly sourceId: string;
  readonly snapshotId: string;
  readonly baseSnapshotId: string | null;
  readonly procedureId: string;
  readonly baseVersionId: string | null;
  readonly requestedMode: DraftingMode;
  readonly kind: DraftingKind;
  readonly requestedBy: string;
  readonly correlationId: string;
  readonly createdAt: Date;
};

export async function insertRun(tx: Tx, tenantId: TenantId, run: NewRun): Promise<void> {
  await db(tx)
    .insertInto('extraction_runs')
    .values({
      id: run.id,
      tenant_id: tenantId,
      source_id: run.sourceId,
      snapshot_id: run.snapshotId,
      base_snapshot_id: run.baseSnapshotId,
      procedure_id: run.procedureId,
      base_version_id: run.baseVersionId,
      requested_mode: run.requestedMode,
      mode: run.requestedMode,
      kind: run.kind,
      status: 'QUEUED',
      stage: 'QUEUED',
      fallback_reason: null,
      requested_by: run.requestedBy,
      correlation_id: run.correlationId,
      created_at: run.createdAt,
      updated_at: run.createdAt,
    })
    .execute();
}

export async function findRun(tx: Tx, tenantId: TenantId, runId: string): Promise<RunRow | null> {
  const row = await db(tx)
    .selectFrom('extraction_runs')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', runId)
    .executeTakeFirst();
  return row ?? null;
}

/** The queued or running run for the same procedure, snapshot and mode, if any. */
export async function findActiveRun(
  tx: Tx,
  tenantId: TenantId,
  key: { procedureId: string; snapshotId: string; requestedMode: DraftingMode },
): Promise<RunRow | null> {
  const row = await db(tx)
    .selectFrom('extraction_runs')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', key.procedureId)
    .where('snapshot_id', '=', key.snapshotId)
    .where('requested_mode', '=', key.requestedMode)
    .where('status', 'in', ['QUEUED', 'RUNNING'])
    .executeTakeFirst();
  return row ?? null;
}

export async function listRunsOfSource(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
  page: { readonly limit: number; readonly before?: { createdAt: Date; id: string } },
): Promise<RunRow[]> {
  let query = db(tx)
    .selectFrom('extraction_runs')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('source_id', '=', sourceId);
  const { before } = page;
  if (before !== undefined) {
    query = query.where((eb) =>
      eb.or([
        eb('created_at', '<', before.createdAt),
        eb.and([eb('created_at', '=', before.createdAt), eb('id', '<', before.id)]),
      ]),
    );
  }
  return query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(page.limit).execute();
}

export type RunChange = {
  readonly mode?: DraftingMode;
  readonly status?: DraftingRunStatus;
  readonly stage?: DraftingStage;
  readonly fallbackReason?: DraftingFallbackReason | null;
  readonly passes?: readonly unknown[];
  readonly coverage?: Record<string, unknown>;
  readonly reviewItems?: readonly unknown[];
  readonly diagnostics?: Record<string, unknown>;
  readonly counts?: Record<string, unknown>;
  readonly provider?: Record<string, unknown> | null;
  readonly promptHashes?: Record<string, unknown>;
  readonly inputDigest?: string | null;
  readonly draftId?: string | null;
  readonly error?: Record<string, unknown> | null;
  readonly latencyMs?: number | null;
  readonly startedAt?: Date;
  readonly completedAt?: Date;
};

const json = (value: unknown): string => JSON.stringify(value);

/** Optimistic update; `false` when the run moved on (another attempt, or terminal). */
export async function updateRun(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
  revision: number,
  change: RunChange,
  now: Date,
): Promise<boolean> {
  const c = change;
  const result = await db(tx)
    .updateTable('extraction_runs')
    .set({
      ...(c.mode === undefined ? {} : { mode: c.mode }),
      ...(c.status === undefined ? {} : { status: c.status }),
      ...(c.stage === undefined ? {} : { stage: c.stage }),
      ...(c.fallbackReason === undefined ? {} : { fallback_reason: c.fallbackReason }),
      ...(c.passes === undefined ? {} : { passes: json(c.passes) }),
      ...(c.coverage === undefined ? {} : { coverage: json(c.coverage) }),
      ...(c.reviewItems === undefined ? {} : { review_items: json(c.reviewItems) }),
      ...(c.diagnostics === undefined ? {} : { diagnostics: json(c.diagnostics) }),
      ...(c.counts === undefined ? {} : { counts: json(c.counts) }),
      ...(c.provider === undefined
        ? {}
        : { provider: c.provider === null ? null : json(c.provider) }),
      ...(c.promptHashes === undefined ? {} : { prompt_hashes: json(c.promptHashes) }),
      ...(c.inputDigest === undefined ? {} : { input_digest: c.inputDigest }),
      ...(c.draftId === undefined ? {} : { draft_id: c.draftId }),
      ...(c.error === undefined ? {} : { error: c.error === null ? null : json(c.error) }),
      ...(c.latencyMs === undefined ? {} : { latency_ms: c.latencyMs }),
      ...(c.startedAt === undefined ? {} : { started_at: c.startedAt }),
      ...(c.completedAt === undefined ? {} : { completed_at: c.completedAt }),
      updated_at: now,
      revision: revision + 1,
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', runId)
    .where('revision', '=', revision)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Reserves one model call of the tenant's daily allowance (POS_AI_DAILY_CALL_CAP), before the
 * call is made: `false` once `cap` calls were reserved on that UTC day.
 */
export async function reserveAiCall(
  tx: Tx,
  tenantId: TenantId,
  usageDate: string,
  cap: number,
  now: Date,
): Promise<boolean> {
  if (cap <= 0) return false;
  const row = await db(tx)
    .insertInto('extraction_ai_usage')
    .values({ tenant_id: tenantId, usage_date: usageDate, calls: 1, updated_at: now })
    .onConflict((oc) =>
      oc
        .columns(['tenant_id', 'usage_date'])
        .doUpdateSet((eb) => ({
          calls: eb(eb.ref('extraction_ai_usage.calls'), '+', 1),
          updated_at: now,
        }))
        .where('extraction_ai_usage.calls', '<', cap),
    )
    .returning('calls')
    .executeTakeFirst();
  return row !== undefined;
}

export async function aiCallsOn(tx: Tx, tenantId: TenantId, usageDate: string): Promise<number> {
  const row = await db(tx)
    .selectFrom('extraction_ai_usage')
    .select('calls')
    .where('tenant_id', '=', tenantId)
    .where('usage_date', '=', usageDate)
    .executeTakeFirst();
  return row?.calls ?? 0;
}

/** Whether the tenant has a drafting run that the model finished (no skeleton fallback). */
export async function hasSucceededAiRun(tx: Tx, tenantId: TenantId): Promise<boolean> {
  const row = await db(tx)
    .selectFrom('extraction_runs')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'SUCCEEDED')
    .where('mode', '=', 'AI')
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}
