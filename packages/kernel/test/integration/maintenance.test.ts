import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withKernelTx } from '../../src/db/tx.js';
import { CronRegistry } from '../../src/jobs/cron.js';
import { TaskRegistry } from '../../src/jobs/define-task.js';
import { ensureAuditPartitions } from '../../src/maintenance/partitions.js';
import {
  OUTBOX_RETENTION_MS,
  PURGE_BATCH_SIZE,
  purgeExpired,
} from '../../src/maintenance/purge.js';
import type { PurgeResult } from '../../src/maintenance/purge.js';
import { KERNEL_CRONS, registerKernelMaintenance } from '../../src/maintenance/tasks.js';
import type { PartitionsResult } from '../../src/maintenance/partitions.js';
import type { SweepResult } from '../../src/jobs/sweeper.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { clock, ids, startRunner, waitFor } from './fixtures/jobs.js';

/** T02-036: retention purges, audit partitions and the kernel maintenance tasks. */
let tdb: TestDatabase;
const tenant = ids.next('tnt');
const DAY_MS = 86_400_000;
const ULID = ids.next('cor').slice('cor_'.length);
const CORRELATION = `cor_${ULID}`;

/** `count` completed idempotency records expiring at `expiresAt` (`null`: `PERMANENT`). */
async function idempotencyRecords(prefix: string, count: number, expiresAt: Date | null) {
  await tdb.postgres.sql(
    `INSERT INTO kernel.idempotency_records
       (tenant_id, principal_key, command, idempotency_key, request_hash, command_id,
        response_status, response_body, response_bytes, retention, correlation_id, expires_at)
     SELECT $1, 'USER:557058:purge', 'createProcedure', $2 || lpad(i::text, 8, '0'),
            'sha256:' || repeat('a', 64), $3, 200, '{"ok":true}', 11,
            CASE WHEN $5::timestamptz IS NULL THEN 'PERMANENT' ELSE 'P7D' END, $4, $5
       FROM generate_series(1, $6::int) AS i`,
    [tenant, prefix, ULID, CORRELATION, expiresAt, count],
  );
}

const idempotencyKeys = async (prefix: string) =>
  (
    await tdb.postgres.sql<{ n: number }>(
      'SELECT count(*)::int AS n FROM kernel.idempotency_records WHERE idempotency_key LIKE $1',
      [`${prefix}%`],
    )
  )[0]?.n;

/** An outbox row created 30 days ago in `status`, published at `publishedAt` when `PUBLISHED`. */
async function outboxRow(status: string, publishedAt: Date | null): Promise<string> {
  const id = ids.next('obx');
  await tdb.postgres.sql(
    `INSERT INTO kernel.outbox_events
       (id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
        aggregate_revision, partition_key, occurred_at, correlation_id, data_origin, envelope,
        envelope_bytes, status, published_at, created_at)
     VALUES ($1, $2, 'ProcedureCreated', '1', 'procedure', 'p-1', 1, $2,
             now() - interval '30 days', $3, 'LIVE', '{}', 2, $4, $5, now() - interval '30 days')`,
    [id, tenant, CORRELATION, status, publishedAt],
  );
  return id;
}

const outboxIds = async () =>
  (await tdb.postgres.sql<{ id: string }>('SELECT id FROM kernel.outbox_events ORDER BY id')).map(
    (row) => row.id,
  );

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('idempotency purge (S02-DR-045)', () => {
  beforeEach(async () => {
    await tdb.postgres.sql('DELETE FROM kernel.idempotency_records');
  });

  it('deletes expired P7D records in batches of 5,000 and keeps the rest', async () => {
    const expired = 2 * PURGE_BATCH_SIZE + 1;
    await idempotencyRecords('expired-', expired, new Date(Date.now() - 60_000));
    await idempotencyRecords('fresh-', 3, new Date(Date.now() + DAY_MS));
    await idempotencyRecords('forever-', 3, null);

    const result = await purgeExpired(tdb.db, clock, 'idempotency_records');
    expect(result).toMatchObject({
      target: 'idempotency_records',
      deleted: expired,
      batches: 3,
      complete: true,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(await idempotencyKeys('expired-')).toBe(0);
    expect(await idempotencyKeys('fresh-')).toBe(3);
    expect(await idempotencyKeys('forever-')).toBe(3);
  });

  it('stops at maxBatches and reports the run incomplete; the next run continues', async () => {
    await idempotencyRecords('backlog-', 25, new Date(Date.now() - 60_000));
    const first = await purgeExpired(tdb.db, clock, 'idempotency_records', {
      batchSize: 10,
      maxBatches: 2,
    });
    expect(first).toMatchObject({ deleted: 20, batches: 2, complete: false });
    const second = await purgeExpired(tdb.db, clock, 'idempotency_records', { batchSize: 10 });
    expect(second).toMatchObject({ deleted: 5, batches: 1, complete: true });
  });

  it('stops a run at a row an operator holds past the lock timeout; the next run continues', async () => {
    await idempotencyRecords('held-', 5, new Date(Date.now() - 60_000));
    const holder = new pg.Client({ connectionString: tdb.postgres.adminUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        "SELECT 1 FROM kernel.idempotency_records WHERE idempotency_key = 'held-00000001' FOR UPDATE",
      );
      const started = Date.now();
      const result = await purgeExpired(tdb.db, clock, 'idempotency_records');
      // The kernel's 2 s lock timeout, not the holder, ends the wait.
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(result).toMatchObject({ deleted: 0, batches: 0, complete: false, contended: true });
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    expect(await purgeExpired(tdb.db, clock, 'idempotency_records')).toMatchObject({
      deleted: 5,
      complete: true,
      contended: false,
    });
  });

  it('ends a run at once while another purge of the table holds its lock', async () => {
    await idempotencyRecords('busy-', 3, new Date(Date.now() - 60_000));
    const other = new pg.Client({ connectionString: tdb.postgres.url('pos_kernel') });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query("SELECT pg_advisory_xact_lock('7253110011'::bigint)");
      expect(await purgeExpired(tdb.db, clock, 'idempotency_records')).toMatchObject({
        deleted: 0,
        batches: 0,
        complete: false,
        contended: true,
      });
      // The outbox purge has its own lock.
      expect((await purgeExpired(tdb.db, clock, 'outbox_events')).contended).toBe(false);
      await other.query('COMMIT');
    } finally {
      await other.end();
    }
    expect((await purgeExpired(tdb.db, clock, 'idempotency_records')).deleted).toBe(3);
  });

  it('is a no-op when nothing is due', async () => {
    expect(await purgeExpired(tdb.db, clock, 'idempotency_records')).toMatchObject({
      deleted: 0,
      batches: 1,
      complete: true,
    });
  });

  it('rejects a non-positive batch size', async () => {
    await expect(
      purgeExpired(tdb.db, clock, 'idempotency_records', { batchSize: 0 }),
    ).rejects.toThrow(/positive integers/);
  });
});

describe('outbox purge (S02-DR-097)', () => {
  beforeEach(async () => {
    await tdb.postgres.sql('DELETE FROM kernel.outbox_events');
  });

  it('deletes PUBLISHED rows 7 days after publication; keeps PENDING and DEAD_LETTERED rows', async () => {
    const old = new Date(Date.now() - OUTBOX_RETENTION_MS - 60_000);
    await outboxRow('PUBLISHED', old);
    const recent = await outboxRow(
      'PUBLISHED',
      new Date(Date.now() - OUTBOX_RETENTION_MS + DAY_MS),
    );
    // Created 30 days ago, yet never purged automatically.
    const pending = await outboxRow('PENDING', null);
    const dead = await outboxRow('DEAD_LETTERED', null);

    const result = await purgeExpired(tdb.db, clock, 'outbox_events');
    expect(result).toMatchObject({ target: 'outbox_events', deleted: 1, complete: true });
    expect(Date.parse(result.cutoff)).toBeLessThanOrEqual(Date.now() - OUTBOX_RETENTION_MS);
    expect(await outboxIds()).toEqual([recent, pending, dead].sort());
  });

  it('skips rows another transaction holds and purges them in a later run', async () => {
    const old = new Date(Date.now() - OUTBOX_RETENTION_MS - 60_000);
    const held = await outboxRow('PUBLISHED', old);
    for (let i = 0; i < 4; i += 1) await outboxRow('PUBLISHED', old);
    const holder = new pg.Client({ connectionString: tdb.postgres.adminUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM kernel.outbox_events WHERE id = $1 FOR UPDATE', [held]);
      const started = Date.now();
      const result = await purgeExpired(tdb.db, clock, 'outbox_events');
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(result).toMatchObject({ deleted: 4, complete: true, contended: false });
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    expect(await outboxIds()).toEqual([held]);
    expect((await purgeExpired(tdb.db, clock, 'outbox_events')).deleted).toBe(1);
    expect(await outboxIds()).toEqual([]);
  });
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
  it('registers four PLATFORM crons and runs each task through the runner', async () => {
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
          partitions.length === 1 && sweeps.length === 1 && purges.length === 2 ? true : undefined,
        15_000,
        'every maintenance task',
      );
      expect(sweeps).toEqual([{ runnerIds: [], recoveredJobs: 0 }]);
      expect(purges.map((p) => p.target).sort()).toEqual(['idempotency_records', 'outbox_events']);
      expect(
        jobs.log.finished.filter((r) => r.jobKey.startsWith('manual:')).map((r) => r.outcome),
      ).toEqual(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED']);
    } finally {
      await jobs.runner.stop();
    }
  });
});
