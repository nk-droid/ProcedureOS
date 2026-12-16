import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { SystemClock } from '../../../src/clock/system-clock.js';
import { Secret } from '../../../src/config/secret.js';
import type { PoolsConfig } from '../../../src/db/pools.js';
import { Database } from '../../../src/db/tx.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import { CronRegistry } from '../../../src/jobs/cron.js';
import { TaskRegistry } from '../../../src/jobs/define-task.js';
import { JobRunner } from '../../../src/jobs/runner.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import { GracefulShutdown } from '../../../src/lifecycle/shutdown.js';
import { registerKernelMaintenance } from '../../../src/maintenance/tasks.js';
import { holdTask } from './tasks.js';

/**
 * A worker process for the process tests (T02-037), composed like `main-worker.ts`: a job runner
 * with the hold task (and the kernel maintenance crons when `WITH_MAINTENANCE=1`), a readiness
 * endpoint and the graceful shutdown sequence. It reports what happens as JSON lines on stdout.
 *
 * Environment: `TEST_APP_URL`, `TEST_KERNEL_URL`, `POS_INSTANCE_ID`, `GRACE_MS`.
 */

const emit = (event: string, fields: Record<string, unknown> = {}) => {
  process.stdout.write(`${JSON.stringify({ event, at: Date.now(), ...fields })}\n`);
};

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const graceMs = Number(env('GRACE_MS'));
const pools: PoolsConfig = {
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: env('POS_INSTANCE_ID'),
  DATABASE_URL_APP: new Secret(env('TEST_APP_URL')),
  DATABASE_URL_KERNEL: new Secret(env('TEST_KERNEL_URL')),
  DB_POOL_APP_MAX: 2,
  DB_POOL_KERNEL_MAX: 4,
  DB_SSL_MODE: 'disable',
};
const db = new Database(pools);
const clock = new SystemClock();
const ids = new UlidGenerator();
const tasks = new TaskRegistry().register(
  holdTask({
    started: (label, attempt) => {
      emit('job.started', { label, attempt });
    },
    finished: (label) => {
      emit('job.finished', { label });
    },
    aborted: (label) => {
      emit('job.aborted', { label });
    },
  }),
);
const crons = new CronRegistry();
if (process.env['WITH_MAINTENANCE'] === '1') {
  registerKernelMaintenance(tasks, crons, {
    db,
    clock,
    hooks: {
      onSweep: (result) => {
        emit('sweep', { ...result });
      },
    },
  });
}
tasks.seal();
crons.seal();

const runner = new JobRunner({
  db,
  scheduler: new KernelJobScheduler({ tasks, ids }),
  audit: new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: true,
  }),
  deadLetters: {
    deadLetter: () => Promise.resolve({ dlqId: ids.next('dlq'), revision: 1, reopened: false }),
    findRecorded: () => Promise.resolve(null),
    resolveReplay: () => Promise.resolve(null),
  },
  clock,
  environment: 'development',
  pools,
  tasks,
  crons,
  ids,
  queueGcIntervalMs: 0,
  shutdownAbortTimeoutMs: graceMs,
  hooks: {
    onAttemptFinished: (result) => {
      emit('job.attempt', { jobKey: result.jobKey, outcome: result.outcome });
    },
  },
});

const readiness = createServer((_request, response) => {
  const ready = shutdown.accepting && runner.state === 'running';
  response.writeHead(ready ? 200 : 503).end();
});

const shutdown = new GracefulShutdown({
  steps: [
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
  await runner.start();
  await new Promise<void>((resolve) => readiness.listen(0, '127.0.0.1', resolve));
  emit('ready', { port: (readiness.address() as AddressInfo).port, runnerId: runner.id });
} catch (error) {
  emit('failed', { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
