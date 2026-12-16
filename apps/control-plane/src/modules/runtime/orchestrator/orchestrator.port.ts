import { zId } from '@procedureos/contracts';
import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { z } from 'zod';

/** Task keys of the runtime's background jobs (S10 design §6, S10-DR-082/083). */
export const RUNTIME_TASKS = {
  advance: 'runtime.advance',
  timerFire: 'runtime.timer-fire',
  recoverySweep: 'runtime.recovery-sweep',
} as const;

export const AdvancePayload = z.strictObject({ runId: zId('run') });
export const TimerFirePayload = z.strictObject({ timerId: zId('tmr'), runId: zId('run') });
export const RecoverySweepPayload = z.strictObject({});

/** One pending advance job per run: repeated requests collapse onto it. */
export const advanceJobKey = (runId: string): string => `rt:adv:${runId}`;
/** The timer's job key; equals `runtime_timers.job_key`. */
export const timerJobKey = (timerId: string): string => `rt:tmr:${timerId}`;
/**
 * Every job of a run runs in the run's named queue, one at a time and in order (S02-DR-091).
 * Graphile named queues under load are not yet measured [VERIFY: SPK-04]; the run lock taken by
 * each job keeps them correct either way (S10-DR-081).
 */
export const runQueue = (runId: string): string => `rt:run:${runId}`;

export type AdvanceRequest = {
  readonly tenantId: TenantId;
  readonly runId: PrefixedId<'run'>;
  /** Not before this instant; default now. */
  readonly runAt?: Instant;
};

export type TimerJob = {
  readonly tenantId: TenantId;
  readonly timerId: PrefixedId<'tmr'>;
  readonly runId: PrefixedId<'run'>;
  readonly fireAt: Instant;
};

/**
 * How runtime units hand work to the worker (T10-017). Every method enqueues in the caller's
 * transaction, so a job exists exactly when the state change that needs it commits.
 */
export type Orchestrator = {
  /** Enqueues `runtime.advance` for the run; a pending one is kept, not duplicated. */
  requestAdvance(tx: Tx, request: AdvanceRequest): Promise<void>;
  /** Enqueues the timer's delayed fire job, replacing a pending one for the same timer. */
  scheduleTimer(tx: Tx, timer: TimerJob): Promise<void>;
  /** Removes the timer's pending job; `false` when none was pending. */
  cancelTimer(tx: Tx, timerId: PrefixedId<'tmr'>): Promise<boolean>;
};
