import type { JobScheduler, PrefixedId, Tx } from '@procedureos/contracts';
import { RUNTIME_TASKS, advanceJobKey, timerJobKey } from './orchestrator.port.js';
import type { AdvanceRequest, Orchestrator, TimerJob } from './orchestrator.port.js';

/**
 * {@link Orchestrator} over the S02 `JobScheduler` (IF-06), i.e. Graphile Worker. Advance jobs use
 * `preserve_run_at`, so a second request neither duplicates nor delays the pending job; timer jobs
 * use `replace`, so rescheduling moves the fire time. The tasks put every job of a run in the
 * run's queue.
 */
export class GraphileOrchestrator implements Orchestrator {
  readonly #scheduler: JobScheduler;

  constructor(scheduler: JobScheduler) {
    this.#scheduler = scheduler;
  }

  requestAdvance(tx: Tx, request: AdvanceRequest): Promise<void> {
    return this.#scheduler.schedule(tx, {
      task: RUNTIME_TASKS.advance,
      tenantId: request.tenantId,
      payload: { runId: request.runId },
      jobKey: advanceJobKey(request.runId),
      jobKeyMode: 'preserve_run_at',
      ...(request.runAt === undefined ? {} : { runAt: request.runAt }),
    });
  }

  scheduleTimer(tx: Tx, timer: TimerJob): Promise<void> {
    return this.#scheduler.schedule(tx, {
      task: RUNTIME_TASKS.timerFire,
      tenantId: timer.tenantId,
      payload: { timerId: timer.timerId, runId: timer.runId },
      jobKey: timerJobKey(timer.timerId),
      jobKeyMode: 'replace',
      runAt: timer.fireAt,
    });
  }

  cancelTimer(tx: Tx, timerId: PrefixedId<'tmr'>): Promise<boolean> {
    return this.#scheduler.cancel(tx, timerJobKey(timerId));
  }
}
