import type { AnyTaskDefinition, CronDefinition } from '@procedureos/kernel';
import { advanceTask } from './advance.job.js';
import type { AdvanceTaskDeps } from './advance.job.js';
import { recoverySweepCron, recoverySweepTask } from './recovery-sweep.job.js';
import type { RecoverySweepDeps } from './recovery-sweep.job.js';
import { timerFireTask } from './timer-fire.job.js';

export type { RuntimeAdvancer } from './advance.job.js';
export type { TenantLister } from './recovery-sweep.job.js';
export { sweepTenant } from './recovery-sweep.job.js';

export type RuntimeTaskDeps = AdvanceTaskDeps & RecoverySweepDeps;

/**
 * The runtime's tasks and crons for the process registries (T10-017). Service-action
 * reconciliation (`runtime.reconcile`) is deferred with service actions (PRG-DEC-02).
 */
export function runtimeTasks(deps: RuntimeTaskDeps): {
  readonly tasks: readonly AnyTaskDefinition[];
  readonly crons: readonly CronDefinition[];
} {
  return {
    tasks: [advanceTask(deps), timerFireTask(deps), recoverySweepTask(deps)],
    crons: [recoverySweepCron],
  };
}
