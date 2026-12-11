import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withKernelTx } from '../../src/db/tx.js';
import { CronRegistry } from '../../src/jobs/cron.js';
import { TaskRegistry } from '../../src/jobs/define-task.js';
import type { SweepResult } from '../../src/jobs/sweeper.js';
import { ensureAuditPartitions } from '../../src/maintenance/partitions.js';
import type { PartitionsResult } from '../../src/maintenance/partitions.js';
import type { PurgeResult } from '../../src/maintenance/purge.js';
import { KERNEL_CRONS, registerKernelMaintenance } from '../../src/maintenance/tasks.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { clock, ids, startRunner, waitFor } from './fixtures/jobs.js';

/** T02-036: audit partition upkeep and the kernel maintenance tasks. */
let tdb: TestDatabase;
const tenant = ids.next('tnt');
const CORRELATION = ids.next('cor');

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('audit partitions (S02-DR-070)', () => {
  it('creates missing months idempotently and counts DEFAULT-partition rows', async () => {
    const before = await ensureAuditPartitions(tdb.db);
    expect(before).toEqual({ created: 0, defaultRows: 0 });

    const more = await ensureAuditPartitions(tdb.db, { months: 5 });
    expect(more.created).toBe(2);
    expect((await ensureAuditPartitions(tdb.db, { months: 5 })).created).toBe(0);

    // A row for a month without a partition lands in DEFAULT (E-15).
    await tdb.postgres.sql(
      `INSERT INTO kernel.audit_events
         (id, tenant_id, occurred_at, kind, action, result, principal_type, principal_ref,
          surface, correlation_id, data_origin, event_hash)
       VALUES ($1, $3, '2031-06-15T00:00:00Z', 'SYSTEM', 'kernel.test.future', 'SUCCEEDED',
               'SYSTEM_JOB', 'SYSTEM_JOB:partitions', 'WORKER', $2, 'LIVE',
               'sha256:' || repeat('0', 64))`,
      [ids.next('aud'), CORRELATION, tenant],
    );
    expect(await ensureAuditPartitions(tdb.db)).toEqual({ created: 0, defaultRows: 1 });
  });
});

describe('kernel maintenance tasks', () => {
  it('registers six PLATFORM crons and runs each task through the runner', async () => {
    const partitions: PartitionsResult[] = [];
    const sweeps: SweepResult[] = [];
    const purges: PurgeResult[] = [];
    const tasks = new TaskRegistry();
    const crons = new CronRegistry();
    registerKernelMaintenance(tasks, crons, {
      db: tdb.db,
      clock,
      hooks: {
        onPartitions: (r) => partitions.push(r),
        onSweep: (r) => sweeps.push(r),
        onPurge: (r) => purges.push(r),
      },
    });
    tasks.seal();
    crons.seal();
    expect(crons.keys()).toEqual(Object.values(KERNEL_CRONS).sort());
    for (const cron of crons.definitions()) expect(tasks.get(cron.task)?.scope).toBe('PLATFORM');

    const jobs = await startRunner(tdb.postgres, tdb.db, tasks, { crons, ids });
    try {
      for (const task of Object.values(KERNEL_CRONS)) {
        await withKernelTx(tdb.db, (tx) =>
          jobs.scheduler.schedule(
            tx,
            { task, payload: {}, jobKey: `manual:${task}` },
            { correlationId: ids.next('cor') },
          ),
        );
      }
      await waitFor(
        () =>
          partitions.length === 1 && sweeps.length === 1 && purges.length === 4 ? true : undefined,
        15_000,
        'every maintenance task',
      );
      expect(sweeps).toEqual([{ runnerIds: [], recoveredJobs: 0 }]);
      expect(purges.map((p) => p.target).sort()).toEqual([
        'dead_letter_items',
        'idempotency_records',
        'inbound_events',
        'outbox_events',
      ]);
      expect(
        jobs.log.finished.filter((r) => r.jobKey.startsWith('manual:')).map((r) => r.outcome),
      ).toEqual(Object.values(KERNEL_CRONS).map(() => 'SUCCEEDED'));
    } finally {
      await jobs.runner.stop();
    }
  });
});
