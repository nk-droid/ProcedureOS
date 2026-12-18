import type { Clock, IdGenerator } from '@procedureos/contracts';
import {
  ConsumerRegistry,
  KernelJobScheduler,
  KernelOutboxWriter,
  SubscriptionRegistry,
  TaskRegistry,
  deliveryTask,
} from '@procedureos/kernel';
import type {
  AnyTaskDefinition,
  CronRegistry,
  Database,
  DeliveryHooks,
  KernelAuditWriter,
  MaintenanceHooks,
} from '@procedureos/kernel';
import { composeMaintenance } from '../kernel/tasks/maintenance.js';
import { COMMAND_EVENTS } from './commands.js';
import { composeRuntime } from './runtime.js';
import type { ComposedRuntime, RuntimeCompositionDeps } from './runtime.js';

export type TaskCompositionDeps = {
  readonly db: Database;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Deliveries write the audit rows their consumers collect. */
  readonly audit: KernelAuditWriter;
  /** Telemetry of the tasks that run here; the `api` role runs none. */
  readonly maintenance?: MaintenanceHooks;
  readonly delivery?: DeliveryHooks;
  /** The execution runtime (S10): its tasks and crons register here, over this scheduler. */
  readonly runtime?: Pick<RuntimeCompositionDeps, 'environment' | 'tenants' | 'ports'>;
  /** Module tasks composed elsewhere: the AI drafter's job (`composeExtraction`). */
  readonly extraTasks?: readonly AnyTaskDefinition[];
};

export type ComposedTasks = {
  /** Sealed: every task of the process. */
  readonly tasks: TaskRegistry;
  /** Sealed: the kernel's cron items, for the worker's runner. */
  readonly crons: CronRegistry;
  /** Sealed: every consumer's subscription, for the worker's publisher. */
  readonly subscriptions: SubscriptionRegistry;
  /** Over {@link ComposedTasks.tasks}. */
  readonly scheduler: KernelJobScheduler;
  /** The runtime composed over the scheduler, when requested. */
  readonly runtime: ComposedRuntime | null;
};

/**
 * The tasks, crons and event consumers of the process (S02-DR-085): the kernel's maintenance tasks
 * and the delivery task over every consumer. Every role composes the same registry, so a job
 * scheduled by one runs on another, and a dead-letter item's task is known wherever it is replayed
 * (`api` for tenant admins, `pos-ops` for operators). Module tasks, crons and consumers register
 * here as their slices land: the runtime's (T10-017) when `runtime` is given. No command bus is bound for deliveries:
 * a consumer that dispatches fails as a code defect until one is composed.
 */
export function composeTasks(deps: TaskCompositionDeps): ComposedTasks {
  const tasks = new TaskRegistry();
  const crons = composeMaintenance({
    tasks,
    db: deps.db,
    clock: deps.clock,
    hooks: deps.maintenance ?? {},
  });
  const scheduler = new KernelJobScheduler({ tasks, ids: deps.ids });
  const runtime =
    deps.runtime === undefined
      ? null
      : composeRuntime({
          ...deps.runtime,
          db: deps.db,
          clock: deps.clock,
          ids: deps.ids,
          audit: deps.audit,
          outbox: new KernelOutboxWriter({ ids: deps.ids, events: COMMAND_EVENTS }),
          scheduler,
        });
  for (const task of runtime?.tasks ?? []) tasks.register(task);
  for (const cron of runtime?.crons ?? []) crons.register(cron);
  for (const task of deps.extraTasks ?? []) tasks.register(task);
  crons.seal();
  const consumers = new ConsumerRegistry().seal();
  const subscriptions = new SubscriptionRegistry();
  for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
  subscriptions.seal();
  tasks
    .register(
      deliveryTask({
        db: deps.db,
        consumers,
        events: COMMAND_EVENTS,
        audit: deps.audit,
        scheduler,
        ids: deps.ids,
        ...(deps.delivery === undefined ? {} : { hooks: deps.delivery }),
      }),
    )
    .seal();
  return { tasks, crons, subscriptions, scheduler, runtime };
}
