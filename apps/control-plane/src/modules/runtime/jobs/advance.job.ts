import { EXECUTION_TERMINAL_STATES } from '@procedureos/contracts';
import type { Instant, Tx } from '@procedureos/contracts';
import { defineTask } from '@procedureos/kernel';
import { AdvancePayload, RUNTIME_TASKS, runQueue } from '../orchestrator/orchestrator.port.js';
import type { LoadedRun, RuntimeStateRepository } from '../repo/state-repository.js';

/**
 * Runs the core's auto-transitions for a locked run and persists them (S10-DR-082). The S10 core
 * loop implements it once the evaluator lands (T10-006); the job only locks, re-checks and calls.
 */
export type RuntimeAdvancer = {
  advance(tx: Tx, loaded: LoadedRun, at: Instant): Promise<void>;
};

export type AdvanceTaskDeps = {
  readonly repo: RuntimeStateRepository;
  readonly advancer: RuntimeAdvancer;
};

const TERMINAL: readonly string[] = EXECUTION_TERMINAL_STATES;

/**
 * `runtime.advance` (T10-017): in one tenant transaction, lock the run, re-check its state and
 * hand it to the advancer. A missing run is a no-op; a terminal run only drops its
 * `needs_advance` flag; a paused or draft run waits for its resume or start.
 */
export function advanceTask(deps: AdvanceTaskDeps) {
  return defineTask({
    key: RUNTIME_TASKS.advance,
    payload: AdvancePayload,
    scope: 'TENANT',
    queue: (payload) => runQueue(payload.runId),
    async handler(ctx, { runId }) {
      await ctx.withTenantTx(async (tx) => {
        const loaded = await deps.repo.lockState(tx, runId);
        if (loaded === null) return;
        const { run } = loaded.state;
        if (TERMINAL.includes(run.state)) {
          if (run.needsAdvance) await deps.repo.updateRun(tx, run, { ...run, needsAdvance: false });
          return;
        }
        if (run.state === 'PAUSED' || run.state === 'DRAFT') return;
        await deps.advancer.advance(tx, loaded, ctx.now);
      });
    },
  });
}
