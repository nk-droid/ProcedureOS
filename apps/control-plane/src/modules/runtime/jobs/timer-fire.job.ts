import { EXECUTION_TERMINAL_STATES } from '@procedureos/contracts';
import { defineTask } from '@procedureos/kernel';
import { RUNTIME_TASKS, TimerFirePayload, runQueue } from '../orchestrator/orchestrator.port.js';
import type { Orchestrator } from '../orchestrator/orchestrator.port.js';
import type { RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeTimerRepository } from '../repo/timer-repository.js';

export type TimerFireTaskDeps = {
  readonly repo: RuntimeStateRepository;
  readonly timers: RuntimeTimerRepository;
  readonly orchestrator: Orchestrator;
};

const TERMINAL: readonly string[] = EXECUTION_TERMINAL_STATES;

/**
 * `runtime.timer-fire` (T10-017): locks the run, then the timer (S10-DR-081). A timer that is no
 * longer `SCHEDULED` is a no-op; on a terminal run it becomes `CANCELLED`; otherwise it is `FIRED`
 * and the run is advanced, where the core reads the fired timer.
 */
export function timerFireTask(deps: TimerFireTaskDeps) {
  return defineTask({
    key: RUNTIME_TASKS.timerFire,
    payload: TimerFirePayload,
    scope: 'TENANT',
    queue: (payload) => runQueue(payload.runId),
    async handler(ctx, { timerId, runId }) {
      await ctx.withTenantTx(async (tx) => {
        const loaded = await deps.repo.lockState(tx, runId);
        const timer = await deps.timers.lock(tx, ctx.tenantId, timerId);
        if (timer?.status !== 'SCHEDULED') return;
        if (loaded === null || TERMINAL.includes(loaded.state.run.state)) {
          await deps.timers.settle(tx, ctx.tenantId, timerId, 'CANCELLED', 'RUN_TERMINAL');
          return;
        }
        await deps.timers.settle(tx, ctx.tenantId, timerId, 'FIRED');
        await deps.orchestrator.requestAdvance(tx, { tenantId: ctx.tenantId, runId });
      });
    },
  });
}
