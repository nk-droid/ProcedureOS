import {
  DraftingPassView,
  DraftingReviewItem,
  DraftingRunSummary,
  DraftingRunView,
  GetDraftingRunParams,
  ListDraftingRunsParams,
  formatInstant,
} from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import { z } from 'zod';
import { readDraftingProcedure } from '../../../procedure/index.js';
import { findRun, listRunsOfSource } from '../../infra/run-repository.js';
import type { RunRow } from '../../infra/run-repository.js';

/*
 * The drafter's reads (judge-path plan §4 B2): one run with its passes, coverage, review items and
 * remaining diagnostics, and the recent runs of a source. Stored JSON is re-validated on the way
 * out; a malformed part reads as empty rather than failing the page.
 */

const at = (value: Date | null): Instant | null => (value === null ? null : formatInstant(value));

const Coverage = DraftingRunView.shape.coverage;
const Diagnostics = DraftingRunView.shape.diagnostics;
/** The stored counts, without the `tokens` kept beside them. */
const Counts = z.object(DraftingRunView.shape.counts.shape);
const Provider = DraftingRunView.shape.provider;
const Hashes = DraftingRunView.shape.promptHashes;
const ErrorView = DraftingRunView.shape.error;

function safe<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fallback;
}

export function runView(row: RunRow): DraftingRunView {
  const counts = safe(Counts.partial(), row.counts, {});
  return DraftingRunView.parse({
    runId: row.id,
    sourceId: row.source_id,
    snapshotId: row.snapshot_id,
    baseSnapshotId: row.base_snapshot_id,
    procedureId: row.procedure_id,
    baseVersionId: row.base_version_id,
    requestedMode: row.requested_mode,
    mode: row.mode,
    kind: row.kind,
    status: row.status,
    stage: row.stage,
    fallbackReason: row.fallback_reason,
    passes: safe(z.array(DraftingPassView).max(20), row.passes, []),
    coverage: safe(Coverage, row.coverage, { total: 0, covered: [], uncovered: [] }),
    reviewItems: safe(z.array(DraftingReviewItem).max(500), row.review_items, []),
    diagnostics: safe(Diagnostics, row.diagnostics, { errors: 0, warnings: 0, remaining: [] }),
    draftId: row.draft_id,
    counts: {
      items: counts.items ?? 0,
      groundingFailures: counts.groundingFailures ?? 0,
      repairRounds: counts.repairRounds ?? 0,
      providerCalls: counts.providerCalls ?? 0,
    },
    tokens: safe(
      z.strictObject({ input: z.number().int().min(0), output: z.number().int().min(0) }),
      (row.counts as { tokens?: unknown } | null)?.tokens,
      { input: 0, output: 0 },
    ),
    latencyMs: row.latency_ms,
    provider: safe(Provider, row.provider, null),
    promptHashes: safe(Hashes, row.prompt_hashes, {}),
    error: safe(ErrorView, row.error, null),
    createdAt: formatInstant(row.created_at),
    startedAt: at(row.started_at),
    completedAt: at(row.completed_at),
  });
}

function runSummary(row: RunRow): DraftingRunSummary {
  const view = runView(row);
  return {
    runId: view.runId,
    snapshotId: view.snapshotId,
    procedureId: view.procedureId,
    baseVersionId: view.baseVersionId,
    requestedMode: view.requestedMode,
    mode: view.mode,
    kind: view.kind,
    status: view.status,
    stage: view.stage,
    fallbackReason: view.fallbackReason,
    draftId: view.draftId,
    reviewItemCount: view.reviewItems.length,
    uncoveredClauseCount: view.coverage.uncovered.length,
    createdAt: view.createdAt,
    completedAt: view.completedAt,
  };
}

/** Runs of a source span procedures: only a tenant-wide `procedure.read` grant lists them. */
function catalogResource(loadedAt: Instant): ResolvedResource {
  return {
    ref: { kind: 'PROCEDURE', id: 'catalog' },
    facts: {
      kind: 'PROCEDURE',
      procedureId: 'catalog',
      ownerAccountIds: [],
      loadedAt,
      loadedBy: 'extraction',
    },
  };
}

export function getDraftingRunQuery() {
  return defineQuery({
    name: 'getDraftingRun',
    params: GetDraftingRunParams,
    kind: 'GET',
    result: DraftingRunView,
    permission: 'procedure.read',
    // The run's procedure is the resource: who may read the procedure may read its runs.
    async resource(tx, { runId }, trusted) {
      const run = await findRun(tx, trusted.tenantId, runId);
      if (run === null) return null;
      const procedure = await readDraftingProcedure(
        tx,
        trusted.tenantId,
        run.procedure_id,
        trusted.receivedAt,
      );
      return procedure?.resource ?? null;
    },

    async handler(ctx, { runId }) {
      const run = await findRun(ctx.tx, ctx.trusted.tenantId, runId);
      if (run === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'DRAFTING_RUN_NOT_FOUND' });
      return runView(run);
    },
  });
}

const PAGE_CURSOR = z.tuple([z.string().max(40), z.string().max(40)]);

export function listDraftingRunsQuery() {
  return defineQuery({
    name: 'listDraftingRuns',
    params: ListDraftingRunsParams,
    kind: 'LIST',
    result: DraftingRunSummary,
    permission: 'procedure.read',
    resource: (_tx, _params, trusted) => Promise.resolve(catalogResource(trusted.receivedAt)),
    sort: { keys: ['createdAt'], direction: 'desc' },
    cursorKey: (item) => [item.createdAt, item.runId],

    async handler(ctx, { sourceId }, page) {
      const after = page.after === null ? null : PAGE_CURSOR.safeParse(page.after);
      const rows = await listRunsOfSource(ctx.tx, ctx.trusted.tenantId, sourceId, {
        limit: page.fetch,
        ...(after?.success === true
          ? { before: { createdAt: new Date(Date.parse(after.data[0])), id: after.data[1] } }
          : {}),
      });
      return rows.map(runSummary);
    },
  });
}

export function draftingQueries() {
  return [getDraftingRunQuery(), listDraftingRunsQuery()] as const;
}
