import { createHash } from 'node:crypto';
import { DraftingRunSummary, StartProcedureDraftingResult } from '@procedureos/contracts';
import type { AgentBusPort, AgentCallContext, DraftFromSopInput } from '@procedureos/contracts';
import { ToolStop, ask, link, okAnswer, pageOf, stopOf } from '../answer.js';
import type { ToolAnswer } from '../answer.js';
import { resolveProcedure, resolveSource } from '../resolve.js';

const REVIEW_NOTE = 'A person must review the draft in ProcedureOS before anything is used.';

const short = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * `draft-from-sop`: starts a drafting run of the imported SOP. Mode `AI`, or `SKELETON` when the
 * caller asks to go without AI. The draft is a new one under an existing procedure and replaces
 * nothing there; a person reviews it, and submitting and publishing stay theirs. The idempotency
 * key (account, tool, procedure and snapshot, mode, minute) makes a model's retry replay the first
 * call instead of starting a second paid run.
 */
export async function draftFromSop(
  bus: AgentBusPort,
  input: DraftFromSopInput,
  ctx: AgentCallContext,
): Promise<ToolAnswer> {
  const { summary: source } = await resolveSource(bus, input);
  const snapshotId = source.currentSnapshotId;
  if (snapshotId === null) {
    throw new ToolStop('NOT_FOUND', `Source ${source.sourceId} has no imported snapshot yet.`);
  }
  const mode = input.withoutAi === true ? 'SKELETON' : 'AI';
  const { procedureId, procedureKey } = await resolveProcedure(bus, input.procedure);
  const minute = Math.floor(Date.parse(ctx.receivedAt) / 60_000);
  const idempotencyKey = `agent:${short(ctx.accountId)}:draft-from-sop:${short(`${procedureId}:${snapshotId}`)}:${mode}:${String(minute)}`;

  const started = await bus.command(
    'startProcedureDrafting',
    { sourceId: source.sourceId, snapshotId, procedureId, mode },
    idempotencyKey,
  );
  const links = [link('Open the procedure', 'procedure', { procedureId })];
  if (!started.ok) {
    if (started.failure.code === 'PRECONDITION_FAILED') {
      // A run for this procedure, snapshot and mode is already queued or running.
      const runs = await ask(
        bus,
        'listDraftingRuns',
        { sourceId: source.sourceId },
        pageOf(DraftingRunSummary),
      );
      const active = runs.items.find(
        (run) =>
          run.procedureId === procedureId &&
          run.snapshotId === snapshotId &&
          (run.status === 'QUEUED' || run.status === 'RUNNING'),
      );
      if (active !== undefined) {
        return okAnswer({
          tool: 'draft-from-sop',
          summary: `Drafting run ${active.runId} is already ${active.status}; no second run was started. ${REVIEW_NOTE}`,
          data: {
            runId: active.runId,
            status: active.status,
            mode,
            alreadyRunning: true,
            procedureId,
            procedure: procedureKey,
            snapshotId,
          },
          links,
        });
      }
    }
    throw stopOf(started.failure);
  }
  const run = StartProcedureDraftingResult.safeParse(started.result);
  if (!run.success) throw new ToolStop('ERROR', 'ProcedureOS returned an unexpected answer.');
  return okAnswer({
    tool: 'draft-from-sop',
    summary: `Drafting run ${run.data.runId} is ${run.data.status} (${mode === 'AI' ? 'AI' : 'skeleton only, no AI'}). ${REVIEW_NOTE}`,
    data: {
      runId: run.data.runId,
      status: run.data.status,
      mode,
      kind: run.data.kind,
      procedureId,
      procedure: procedureKey,
      snapshotId: run.data.snapshotId,
      reviewRequired: true,
    },
    links,
    limits: [
      'The draft is not available yet: the run works in the background. Open the procedure in ProcedureOS to see it.',
    ],
  });
}
