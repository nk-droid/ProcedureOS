import { sha256Of } from '@procedureos/contracts';
import type { AiProvider, DraftingStage, Instant, TenantId, Tx } from '@procedureos/contracts';
import { defineTask } from '@procedureos/kernel';
import type { TenantJobContext } from '@procedureos/kernel';
import { z } from 'zod';
import { readDraftingBaseDocument, readDraftingProcedure } from '../../procedure/index.js';
import { diffClauseTexts, readSnapshotClauses, readSnapshotHead } from '../../source/index.js';
import { RUN_DRAFTING_TASK } from '../app/commands/start-procedure-drafting.js';
import { runDraftingPipeline } from '../app/drafting-pipeline.js';
import type {
  DraftCompiler,
  DraftingCallEvent,
  PipelineInput,
  PipelineResult,
} from '../app/drafting-pipeline.js';
import { bumpMinor } from '../domain/assemble.js';
import type { DraftingVocabulary } from '../domain/vocabulary.js';
import { findRun, reserveAiCall, updateRun } from '../infra/run-repository.js';
import type { RunChange, RunRow } from '../infra/run-repository.js';

/*
 * `extraction.run-drafting` (judge-path plan §4 B2): runs one queued drafting run in the worker.
 * Reads happen in a first short transaction, the model calls between transactions (none inside
 * one; each reserves the daily allowance in its own), and the draft is saved in a last
 * transaction, as the requesting author, together with the run's result. A run that is already
 * terminal is left alone, so a retried job never drafts twice.
 */

/** What the job saves through: the procedure commands, dispatched as the requester. */
export type DraftWriter = {
  write(
    job: TenantJobContext,
    tx: Tx,
    input: {
      readonly runId: string;
      readonly procedureId: string;
      readonly baseVersionId: string | null;
      readonly snapshotId: string;
      readonly document: Record<string, unknown>;
      readonly requestedBy: string;
    },
  ): Promise<
    | { readonly ok: true; readonly draftId: string }
    | { readonly ok: false; readonly code: string; readonly reason: string }
  >;
};

export type DraftingLog = {
  info(
    fields: Readonly<Record<string, unknown>>,
    event: 'drafting.call' | 'drafting.completed',
  ): void;
};

export type DraftingTaskDeps = {
  readonly vocabulary: () => DraftingVocabulary;
  readonly compiler: DraftCompiler;
  /** The configured model, or `null` when OLLAMA_MODEL or its key is missing. */
  readonly provider: () => AiProvider | null;
  /** POS_AI_DAILY_CALL_CAP: model calls per tenant per UTC day. */
  readonly dailyCap: number;
  readonly writer: DraftWriter;
  readonly boundary?: () => string;
  readonly monotonicMs?: () => number;
  /** The run's own deadline for model calls, below the task timeout. Default 780 s. */
  readonly deadlineMs?: number;
  readonly log?: DraftingLog;
};

const TASK_TIMEOUT_MS = 900_000;
const DEFAULT_DEADLINE_MS = 780_000;

const Payload = z.strictObject({ runId: z.string().regex(/^exr_[0-7][0-9A-HJKMNP-TV-Z]{25}$/) });

/** A rejected save rolls the last transaction back; the run is then marked failed alone. */
class SaveRejected extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
  ) {
    super(`draft save rejected: ${code}`);
    this.name = 'SaveRejected';
  }
}

const TERMINAL = new Set(['SUCCEEDED', 'FAILED']);

function randomBoundary(): string {
  return sha256Of(`${crypto.randomUUID()}${crypto.randomUUID()}`).slice(7, 31);
}

type Prepared = {
  readonly run: RunRow;
  readonly input: Pick<
    PipelineInput,
    'kind' | 'requestedMode' | 'source' | 'procedure' | 'clauses' | 'patch'
  >;
};

async function prepare(
  tx: Tx,
  tenantId: TenantId,
  run: RunRow,
  now: Instant,
): Promise<Prepared | string> {
  const procedure = await readDraftingProcedure(tx, tenantId, run.procedure_id, now);
  if (procedure === null) return 'PROCEDURE_NOT_FOUND';
  const snapshot = await readSnapshotHead(tx, tenantId, run.snapshot_id);
  if (snapshot === null) return 'SNAPSHOT_NOT_FOUND';
  const clauses = await readSnapshotClauses(tx, tenantId, run.snapshot_id);
  let patch: PipelineInput['patch'] = null;
  if (run.kind === 'PATCH') {
    if (run.base_version_id === null || run.base_snapshot_id === null) return 'BASE_MISSING';
    const base = await readDraftingBaseDocument(tx, tenantId, run.base_version_id);
    if (base === null) return 'BASE_VERSION_NOT_FOUND';
    const from = await readSnapshotClauses(tx, tenantId, run.base_snapshot_id);
    patch = { base, diff: diffClauseTexts(from, clauses) };
  }
  return {
    run,
    input: {
      kind: run.kind,
      requestedMode: run.requested_mode,
      source: {
        sourceId: run.source_id,
        snapshotId: run.snapshot_id,
        version: String(snapshot.sourceVersion),
      },
      procedure: {
        key: procedure.key,
        name: procedure.name,
        // A first draft is 1.0.0; after a publication, the next minor (the author may change it).
        releaseVersion: bumpMinor(procedure.latestPublishedSemver) ?? '1.0.0',
      },
      clauses,
      patch,
    },
  };
}

function resultChange(result: PipelineResult): RunChange {
  return {
    mode: result.mode,
    fallbackReason: result.mode === 'SKELETON' ? result.fallbackReason : null,
    passes: result.passes,
    coverage: result.coverage,
    reviewItems: result.reviewItems,
    diagnostics: result.diagnostics,
    counts: { ...result.counts, tokens: result.tokens },
    provider: result.provider,
    promptHashes: result.promptHashes,
  };
}

export function runDraftingTask(deps: DraftingTaskDeps) {
  const monotonicMs = deps.monotonicMs ?? (() => performance.now());
  return defineTask({
    key: RUN_DRAFTING_TASK,
    payload: Payload,
    scope: 'TENANT',
    maxAttempts: 2,
    timeoutMs: TASK_TIMEOUT_MS,

    async handler(ctx, { runId }) {
      const started = monotonicMs();
      const tenantId = ctx.tenantId;
      const nowDate = () => new Date(Date.parse(ctx.now));
      let revision = 0;
      const update = (tx: Tx, change: RunChange): Promise<boolean> =>
        updateRun(tx, tenantId, runId, revision, change, nowDate()).then((ok) => {
          if (ok) revision += 1;
          return ok;
        });

      const prepared = await ctx.withTenantTx(async (tx) => {
        const run = await findRun(tx, tenantId, runId);
        if (run === null || TERMINAL.has(run.status)) return null;
        revision = run.revision;
        const ready = await prepare(tx, tenantId, run, ctx.now);
        if (typeof ready === 'string') {
          await update(tx, {
            status: 'FAILED',
            stage: 'DONE',
            error: { code: 'PRECONDITION_FAILED', reason: ready },
            completedAt: nowDate(),
          });
          return null;
        }
        await update(tx, {
          status: 'RUNNING',
          stage: 'PREPARING',
          ...(run.started_at === null ? { startedAt: nowDate() } : {}),
        });
        return ready;
      });
      if (prepared === null) return;

      const { run } = prepared;
      const vocabulary = deps.vocabulary();
      const usageDate = ctx.now.slice(0, 10);
      const onCall = (event: DraftingCallEvent) => {
        deps.log?.info(
          {
            jobKey: ctx.jobKey,
            pass: event.pass,
            round: event.round,
            outcome: event.outcome,
            code: event.code ?? undefined,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            durationMs: event.durationMs,
          },
          'drafting.call',
        );
      };
      const result = await runDraftingPipeline({
        ...prepared.input,
        runId,
        vocabulary,
        provider: deps.provider(),
        compiler: deps.compiler,
        reserveCall: () =>
          ctx.withTenantTx((tx) =>
            reserveAiCall(tx, tenantId, usageDate, deps.dailyCap, nowDate()),
          ),
        boundary: (deps.boundary ?? randomBoundary)(),
        tenantIdHash: sha256Of(tenantId),
        correlationId: run.correlation_id,
        monotonicMs,
        deadlineAt: started + (deps.deadlineMs ?? DEFAULT_DEADLINE_MS),
        signal: ctx.signal,
        onStage: (stage: DraftingStage) =>
          ctx.withTenantTx((tx) => update(tx, { stage })).then(() => undefined),
        onCall,
      });

      const finished = () => Math.max(0, Math.round(monotonicMs() - started));
      try {
        await ctx.withTenantTx(async (tx) => {
          await update(tx, { stage: 'SAVING' });
          const written = await deps.writer.write(ctx, tx, {
            runId,
            procedureId: run.procedure_id,
            baseVersionId: run.base_version_id,
            snapshotId: run.snapshot_id,
            document: result.document,
            requestedBy: run.requested_by,
          });
          if (!written.ok) throw new SaveRejected(written.code, written.reason);
          await update(tx, {
            ...resultChange(result),
            status: 'SUCCEEDED',
            stage: 'DONE',
            draftId: written.draftId,
            latencyMs: finished(),
            completedAt: nowDate(),
          });
        });
      } catch (error) {
        if (!(error instanceof SaveRejected)) throw error;
        await ctx.withTenantTx(async (tx) => {
          const current = await findRun(tx, tenantId, runId);
          if (current === null || TERMINAL.has(current.status)) return;
          revision = current.revision;
          await update(tx, {
            ...resultChange(result),
            status: 'FAILED',
            stage: 'DONE',
            error: { code: error.code.slice(0, 64), reason: error.reason.slice(0, 200) },
            latencyMs: finished(),
            completedAt: nowDate(),
          });
        });
      }
      deps.log?.info(
        {
          jobKey: ctx.jobKey,
          mode: result.mode,
          kind: run.kind,
          fallbackReason: result.fallbackReason ?? undefined,
          count: result.reviewItems.length,
          repairRounds: result.counts.repairRounds,
          inputTokens: result.tokens.input,
          outputTokens: result.tokens.output,
          durationMs: finished(),
        },
        'drafting.completed',
      );
    },
  });
}
