import type { Environment, Instant, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { defineCron, defineTask } from '@procedureos/kernel';
import type { Database, PlatformJobContext } from '@procedureos/kernel';
import { RUNTIME_TASKS, RecoverySweepPayload } from '../orchestrator/orchestrator.port.js';
import type { Orchestrator } from '../orchestrator/orchestrator.port.js';
import type { RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeTimerRepository } from '../repo/timer-repository.js';

/** The tenants the sweep visits; S03 provides it at composition. */
export type TenantLister = {
  listActiveTenantIds(): Promise<readonly TenantId[]>;
};

export type RecoverySweepDeps = {
  readonly db: Database;
  readonly environment: Environment;
  readonly tenants: TenantLister;
  readonly repo: RuntimeStateRepository;
  readonly timers: RuntimeTimerRepository;
  readonly orchestrator: Orchestrator;
};

/** Runs and timers re-enqueued per tenant and sweep. */
export const SWEEP_BATCH = 100;
/** A scheduled timer this late is presumed to have lost its job. */
export const TIMER_GRACE_MS = 60_000;

/**
 * Re-enqueues one tenant's lost work (S10-DR-083): advance jobs for runs flagged `needs_advance`
 * and fire jobs for overdue `SCHEDULED` timers. Job keys make a re-enqueue of work that is still
 * pending a no-op. Returns how many jobs it requested.
 */
export async function sweepTenant(
  tx: Tx,
  deps: Pick<RecoverySweepDeps, 'repo' | 'timers' | 'orchestrator'>,
  tenantId: TenantId,
  now: Instant,
): Promise<number> {
  const runs = await deps.repo.listNeedingAdvance(tx, tenantId, SWEEP_BATCH);
  for (const runId of runs) await deps.orchestrator.requestAdvance(tx, { tenantId, runId });
  const before = new Date(Date.parse(now) - TIMER_GRACE_MS).toISOString() as Instant;
  const timers = await deps.timers.listOverdue(tx, tenantId, before, SWEEP_BATCH);
  for (const timer of timers) {
    await deps.orchestrator.scheduleTimer(tx, {
      tenantId,
      timerId: timer.timerId,
      runId: timer.runId,
      fireAt: timer.fireAt,
    });
  }
  return runs.length + timers.length;
}

/** The sweep's tenant transaction: `SYSTEM_JOB` on `WORKER`, as the kernel builds for jobs. */
function sweepContext(ctx: PlatformJobContext, tenantId: TenantId, environment: Environment) {
  const trusted: TrustedContext = {
    tenantId,
    // The sweep only re-enqueues jobs and makes no Atlassian call; runtime rows take their data
    // origin from the run, so a sample tenant's runs stay SYNTHETIC.
    workspace: 'LIVE',
    installationId: '',
    cloudId: '',
    environment,
    principal: { type: 'SYSTEM_JOB', jobKey: ctx.jobKey },
    surface: 'WORKER',
    tokens: { user: false, app: false },
    correlationId: ctx.correlationId,
    locale: 'en',
    timezone: 'UTC',
    receivedAt: ctx.now,
  };
  return trusted;
}

/**
 * `runtime.recovery-sweep` (T10-017): a `PLATFORM` task the cron below runs every minute. It visits
 * each active tenant in its own short transaction, so one tenant's failure does not stop the rest;
 * the first failure is rethrown at the end for the task's retry.
 */
export function recoverySweepTask(deps: RecoverySweepDeps) {
  return defineTask({
    key: RUNTIME_TASKS.recoverySweep,
    payload: RecoverySweepPayload,
    scope: 'PLATFORM',
    async handler(ctx) {
      let failure: Error | undefined;
      for (const tenantId of await deps.tenants.listActiveTenantIds()) {
        if (ctx.signal.aborted) break;
        try {
          await deps.db.withTenantTx(sweepContext(ctx, tenantId, deps.environment), {}, (tx) =>
            sweepTenant(tx, deps, tenantId, ctx.now),
          );
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error('sweep failed', { cause: error });
        }
      }
      if (failure !== undefined) throw failure;
    },
  });
}

/** Every minute (design §6, S10-DR-083). */
export const recoverySweepCron = defineCron({
  key: RUNTIME_TASKS.recoverySweep,
  schedule: '* * * * *',
  task: RUNTIME_TASKS.recoverySweep,
});
