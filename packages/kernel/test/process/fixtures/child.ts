import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { withKernelTx } from '../../../src/db/tx.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import { TaskRegistry } from '../../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import { HOLD_TASK, holdTask } from './tasks.js';

/** Spawns `fixtures/worker.ts` and follows what it reports (T02-037 process tests). */
const KERNEL_DIR = fileURLToPath(new URL('../../../', import.meta.url));
const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url));

export type WorkerEvent = { readonly event: string; readonly [field: string]: unknown };
export type Exit = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

export type WorkerOptions = {
  readonly instance: string;
  readonly graceMs: number;
  readonly maintenance?: boolean;
  /** Another worker script than `fixtures/worker.ts`, reporting the same `ready` event. */
  readonly script?: string;
  /** More environment for the script. */
  readonly env?: Readonly<Record<string, string>>;
};

export class WorkerProcess {
  readonly events: WorkerEvent[] = [];
  readonly exited: Promise<Exit>;
  #stderr = '';
  readonly #child: ChildProcess;

  constructor(tdb: TestDatabase, options: WorkerOptions) {
    this.#child = spawn(process.execPath, ['--import', 'tsx', options.script ?? WORKER], {
      cwd: KERNEL_DIR,
      env: {
        ...process.env,
        TEST_APP_URL: tdb.postgres.url('pos_app'),
        TEST_KERNEL_URL: tdb.postgres.url('pos_kernel'),
        POS_INSTANCE_ID: options.instance,
        GRACE_MS: String(options.graceMs),
        WITH_MAINTENANCE: options.maintenance === true ? '1' : '0',
        ...options.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const { stdout, stderr } = this.#child;
    if (stdout === null || stderr === null) throw new Error('worker stdio is not piped');
    createInterface({ input: stdout }).on('line', (line) => {
      const event = parseEvent(line);
      if (event !== undefined) this.events.push(event);
    });
    stderr.on('data', (chunk: Buffer) => {
      this.#stderr += chunk.toString('utf8');
    });
    this.exited = new Promise((resolve) => {
      this.#child.on('exit', (code, signal) => {
        resolve({ code, signal });
      });
    });
  }

  get stderr(): string {
    return this.#stderr;
  }

  kill(signal: NodeJS.Signals): void {
    this.#child.kill(signal);
  }

  /** The first event named `event` (and matching `fields`), waiting up to `timeoutMs`. */
  async next(
    event: string,
    fields: Record<string, unknown> = {},
    timeoutMs = 20_000,
  ): Promise<WorkerEvent> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const found = this.events.find(
        (e) => e.event === event && Object.entries(fields).every(([k, v]) => e[k] === v),
      );
      if (found !== undefined) return found;
      if (performance.now() > deadline) {
        throw new Error(`no ${event} event; stderr: ${this.#stderr.slice(-2_000)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  has(event: string, fields: Record<string, unknown> = {}): boolean {
    return this.events.some(
      (e) => e.event === event && Object.entries(fields).every(([k, v]) => e[k] === v),
    );
  }

  /** Ends the process if a test left it running. */
  async stop(): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    this.#child.kill('SIGKILL');
    await this.exited;
  }
}

function parseEvent(line: string): WorkerEvent | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== 'object' || value === null) return undefined;
    const event = (value as { event?: unknown }).event;
    return typeof event === 'string' ? (value as WorkerEvent) : undefined;
  } catch {
    return undefined;
  }
}

/** Starts a worker and waits until it is ready; resolves with its readiness URL and runner ID. */
export async function startWorker(
  tdb: TestDatabase,
  options: WorkerOptions,
): Promise<{
  readonly worker: WorkerProcess;
  readonly readyUrl: string;
  readonly runnerId: string;
}> {
  const worker = new WorkerProcess(tdb, options);
  const ready = await worker.next('ready', {}, 60_000);
  return {
    worker,
    readyUrl: `http://127.0.0.1:${String(ready['port'])}/ready`,
    runnerId: String(ready['runnerId']),
  };
}

const ids = new UlidGenerator();
const scheduler = new KernelJobScheduler({
  tasks: new TaskRegistry().register(holdTask()).seal(),
  ids,
});

/** Schedules a hold job as the application would. */
export async function scheduleHold(
  tdb: TestDatabase,
  label: string,
  holdMs: number,
): Promise<void> {
  await withKernelTx(tdb.db, (tx) =>
    scheduler.schedule(
      tx,
      { task: HOLD_TASK, payload: { label, holdMs }, jobKey: label },
      { correlationId: ids.next('cor') },
    ),
  );
}

export type HoldJob = {
  readonly key: string;
  readonly locked_by: string | null;
  readonly attempts: number;
  readonly last_error: string | null;
};

/** The physical jobs of the hold task. */
export const holdJobs = (tdb: TestDatabase) =>
  tdb.postgres.sql<HoldJob>(
    `SELECT j.key, j.locked_by, j.attempts, j.last_error
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE t.identifier = $1 ORDER BY j.id`,
    [HOLD_TASK],
    'pos_kernel',
  );

/** HTTP status of the readiness endpoint, or 0 when it no longer answers. */
export async function readiness(url: string): Promise<number> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
    return response.status;
  } catch {
    return 0;
  }
}
