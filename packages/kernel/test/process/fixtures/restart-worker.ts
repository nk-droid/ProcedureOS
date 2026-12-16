import { Buffer } from 'node:buffer';
import { writeSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Tx } from '@procedureos/contracts';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { SystemClock } from '../../../src/clock/system-clock.js';
import { Secret } from '../../../src/config/secret.js';
import { AggregateLockRegistry } from '../../../src/db/aggregate-locks.js';
import type { PoolsConfig } from '../../../src/db/pools.js';
import { Database } from '../../../src/db/tx.js';
import { PermanentError } from '../../../src/errors/permanent-error.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import { DeadLetterStore } from '../../../src/jobs/dead-letter.js';
import { TaskRegistry } from '../../../src/jobs/define-task.js';
import { JobRunner } from '../../../src/jobs/runner.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import type { JobOrigin, PreparedJob } from '../../../src/jobs/scheduler.js';
import { WorkerSweeper } from '../../../src/jobs/sweeper.js';
import { GracefulShutdown } from '../../../src/lifecycle/shutdown.js';
import {
  ConsumerRegistry,
  DELIVERY_TASK,
  deliveryTask,
  subscribe,
} from '../../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../../src/outbox/publisher.js';
import { SubscriptionRegistry } from '../../../src/outbox/subscriptions.js';
import { KernelOutboxWriter } from '../../../src/outbox/writer.js';
import { CommandBus } from '../../../src/pipeline/command-bus.js';
import { defineCommand } from '../../../src/pipeline/define-command.js';
import { CommandRegistry } from '../../../src/pipeline/registry.js';
import { FakeAuthorizationService } from '../../../src/testing/authorization.js';
import { FakeFlagReader } from '../../../src/testing/flags.js';
import {
  COUNTER_CONSUMER,
  COUNT_COMMAND,
  EVENTS,
  KILL_POINTS,
  applyEffect,
  countTask,
} from './restart.js';
import type { KillPoint } from './restart.js';

/**
 * The worker of the restart proof (T02-039), composed like `main-worker.ts`: a job runner with the
 * counting task and the delivery task (one counting consumer), the outbox publisher, the
 * dead-letter store and a crash-recovery sweeper on a short interval instead of the minute cron.
 * Armed with `KILL_POINT` and `KILL_TARGET` (a job label or an event ID), it reports reaching the
 * point and then holds the whole process there, transactions open as they are, until the test
 * SIGKILLs it. It reports what happens as JSON lines on stdout, written synchronously so that
 * nothing is still buffered when it is held.
 *
 * Environment: `TEST_APP_URL`, `TEST_KERNEL_URL`, `POS_INSTANCE_ID`, `GRACE_MS`, `CONCURRENCY`,
 * `SWEEP_EVERY_MS`, `STALE_AFTER_MS`, optionally `KILL_POINT` and `KILL_TARGET`.
 */

const writeLine = (line: string) => {
  const bytes = Buffer.from(`${line}\n`, 'utf8');
  let offset = 0;
  while (offset < bytes.length) {
    try {
      offset += writeSync(1, bytes, offset);
    } catch (error) {
      // A full non-blocking pipe: the test reads continuously, so try again.
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
    }
  }
};

const emit = (event: string, fields: Record<string, unknown> = {}) => {
  writeLine(JSON.stringify({ event, at: Date.now(), ...fields }));
};

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const killPoint = process.env['KILL_POINT'] ?? '';
const killTarget = process.env['KILL_TARGET'] ?? '';
if (killPoint !== '' && !(KILL_POINTS as readonly string[]).includes(killPoint)) {
  throw new Error(`unknown KILL_POINT ${killPoint}`);
}
const armed = (point: KillPoint, target: string) => killPoint === point && killTarget === target;

const held = new Int32Array(new SharedArrayBuffer(4));

/** Reports the point, then blocks the process synchronously: nothing runs until the SIGKILL. */
function hold(point: KillPoint, fields: Record<string, unknown>): never {
  emit('kill.point', { point, ...fields });
  for (;;) Atomics.wait(held, 0, 0);
}

const graceMs = Number(env('GRACE_MS'));
const pools: PoolsConfig = {
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: env('POS_INSTANCE_ID'),
  DATABASE_URL_APP: new Secret(env('TEST_APP_URL')),
  DATABASE_URL_KERNEL: new Secret(env('TEST_KERNEL_URL')),
  DB_POOL_APP_MAX: 4,
  DB_POOL_KERNEL_MAX: 4,
  DB_SSL_MODE: 'disable',
};
const db = new Database(pools);
const clock = new SystemClock();
const ids = new UlidGenerator();
const audit = new KernelAuditWriter({
  clock,
  ids,
  payloads: new AuditPayloadRegistry(),
  strictPayloads: true,
});
const deadLetters = new DeadLetterStore({ ids, clock });
const tasks = new TaskRegistry();
const scheduler = new KernelJobScheduler({ tasks, ids });

const LabelPayload = z.strictObject({ label: z.string().min(1).max(64) });
const countCommand = defineCommand({
  name: COUNT_COMMAND,
  payload: LabelPayload,
  result: LabelPayload,
  permission: 'procedure.author',
  allowedPrincipals: ['SYSTEM_JOB'],
  async handler(ctx, payload) {
    await applyEffect(ctx.tx, 'job', payload.label);
    if (armed('job.in-tx', payload.label)) hold('job.in-tx', { label: payload.label });
    return { result: { label: payload.label }, revisions: {} };
  },
});

const bus = new CommandBus({
  registry: new CommandRegistry().register(countCommand).seal(),
  db,
  flags: new FakeFlagReader(),
  authz: new FakeAuthorizationService().allow('procedure.author'),
  locks: new AggregateLockRegistry(),
  audit,
  outbox: new KernelOutboxWriter({ ids, events: EVENTS }),
  events: EVENTS,
  jobs: scheduler,
  clock,
  ids,
  pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
});

tasks.register(
  countTask({
    async handler(ctx, payload) {
      emit('count.started', { label: payload.label, attempt: ctx.attempt });
      if (payload.fail === true) throw new PermanentError('COUNT_REFUSED', 'the count is refused');
      // The job's own idempotency key: a re-run replays the committed command (S02-DR-027).
      const outcome = await bus.dispatch(
        ctx.trusted,
        {
          command: COUNT_COMMAND,
          schemaVersion: '1',
          commandId: ids.next('cor').slice('cor_'.length),
          idempotencyKey: `job:${ctx.jobKey}`,
          payload: { label: payload.label },
        },
        { signal: ctx.signal },
      );
      if (!outcome.ok) throw new Error(`count refused with ${outcome.rejection.code}`);
      emit('count.committed', { label: payload.label, replayed: outcome.replayed });
      if (armed('job.after-commit', payload.label)) {
        hold('job.after-commit', { label: payload.label });
      }
    },
    onDeadLetter(_tx: Tx, item) {
      if (armed('dlq.in-tx', item.jobKey)) hold('dlq.in-tx', { label: item.jobKey });
      return Promise.resolve();
    },
  }),
);

const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: COUNTER_CONSUMER,
      eventTypes: ['ProcedureCreated'],
      ordering: 'NONE',
      maxAttempts: 3,
      backoff: { baseMs: 200, capMs: 1_000 },
      async handler(ctx, event) {
        emit('consumer.started', { eventId: event.eventId, attempt: ctx.attempt });
        await applyEffect(ctx.tx, 'event', event.eventId);
        if (armed('delivery.in-tx', event.eventId)) {
          hold('delivery.in-tx', { eventId: event.eventId });
        }
      },
    }),
  )
  .seal();
tasks.register(
  deliveryTask({
    db,
    consumers,
    events: EVENTS,
    audit,
    scheduler,
    ids,
    commands: bus,
    hooks: {
      onDelivered: (outcome) => {
        emit('delivery', {
          eventId: outcome.eventId,
          result: outcome.result,
          deliveryCount: outcome.deliveryCount,
        });
        if (outcome.result === 'PROCESSED' && armed('delivery.after-commit', outcome.eventId)) {
          hold('delivery.after-commit', { eventId: outcome.eventId });
        }
      },
    },
  }),
);
tasks.seal();

/** The publisher's scheduler: holds right after adding the target event's delivery job. */
class HoldingScheduler extends KernelJobScheduler {
  override async schedule(
    tx: Tx,
    spec: Parameters<KernelJobScheduler['schedule']>[1],
    origin?: JobOrigin,
  ): Promise<void> {
    await super.schedule(tx, spec, origin);
    const job = spec as PreparedJob;
    const eventId = (job.data as { eventId?: string } | undefined)?.eventId ?? '';
    if (job.definition.key === DELIVERY_TASK && armed('publish.after-add-job', eventId)) {
      hold('publish.after-add-job', { eventId });
    }
  }
}

const subscriptions = new SubscriptionRegistry();
for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
const publisher = new OutboxPublisher({
  db,
  scheduler: new HoldingScheduler({ tasks, ids }),
  subscriptions: subscriptions.seal(),
  audit,
  deadLetters,
  clock,
  pollIntervalMs: 200,
  hooks: {
    onBatch: (batch) => {
      const eventIds = batch.published.map((event) => event.eventId);
      emit('published', { eventIds });
      const target = eventIds.find((eventId) => armed('publish.after-commit', eventId));
      if (target !== undefined) hold('publish.after-commit', { eventId: target });
    },
    onBatchFailed: (failure) => {
      emit('publish.failed', { ...failure });
    },
  },
});

const runner = new JobRunner({
  db,
  scheduler,
  audit,
  deadLetters,
  clock,
  environment: 'development',
  pools,
  tasks,
  ids,
  concurrency: Number(env('CONCURRENCY')),
  pollIntervalMs: 200,
  queueGcIntervalMs: 0,
  shutdownAbortTimeoutMs: graceMs,
  hooks: {
    onAttemptStarted: (attempt) => {
      emit('job.started', { task: attempt.task, jobKey: attempt.jobKey, attempt: attempt.attempt });
    },
    onAttemptFinished: (result) => {
      emit('job.attempt', {
        task: result.task,
        jobKey: result.jobKey,
        outcome: result.outcome,
        dlqId: result.dlqId,
      });
      if (result.outcome === 'DEAD_LETTERED' && armed('dlq.after-commit', result.jobKey)) {
        hold('dlq.after-commit', { label: result.jobKey });
      }
    },
  },
});

// The kernel.workers.sweep cron runs every minute; the proof sweeps every SWEEP_EVERY_MS instead.
const sweeper = new WorkerSweeper({ db, clock, staleAfterMs: Number(env('STALE_AFTER_MS')) });
let sweeping: Promise<void> | undefined;
const sweeps = setInterval(
  () => {
    sweeping ??= sweeper
      .sweep()
      .then((result) => {
        if (result.recoveredJobs > 0 || result.runnerIds.length > 0) emit('sweep', { ...result });
      })
      .catch((error: unknown) => {
        emit('sweep.failed', { error: error instanceof Error ? error.name : typeof error });
      })
      .finally(() => {
        sweeping = undefined;
      });
  },
  Number(env('SWEEP_EVERY_MS')),
);

const readiness = createServer((_request, response) => {
  const ready = shutdown.accepting && runner.state === 'running' && publisher.state === 'running';
  response.writeHead(ready ? 200 : 503).end();
});

const shutdown = new GracefulShutdown({
  steps: [
    {
      name: 'sweeper',
      run: async () => {
        clearInterval(sweeps);
        await sweeping;
      },
    },
    { name: 'publisher', run: () => publisher.stop() },
    { name: 'jobs', run: () => runner.stop() },
    {
      name: 'admin',
      run: () =>
        new Promise<void>((resolve, reject) => {
          readiness.closeAllConnections();
          readiness.close((error) => {
            if (error === undefined) resolve();
            else reject(error);
          });
        }),
    },
    { name: 'database', run: () => db.end() },
  ],
  deadlineMs: graceMs + 5_000,
  exit: (code) => {
    emit('exit', { code });
    process.exit(code);
  },
  onEvent: (event) => {
    emit(`shutdown.${event.type}`, { ...event });
  },
}).listen(process);

try {
  // An armed worker may be held before it is ready: name its runner (the `locked_by` of its jobs)
  // first. The ID is assigned before start() first waits.
  const starting = runner.start();
  emit('runner', { runnerId: runner.id });
  await starting;
  await publisher.start();
  await new Promise<void>((resolve) => readiness.listen(0, '127.0.0.1', resolve));
  emit('ready', { port: (readiness.address() as AddressInfo).port, runnerId: runner.id });
} catch (error) {
  emit('failed', { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
