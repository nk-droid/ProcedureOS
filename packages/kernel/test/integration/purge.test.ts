import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEAD_LETTER_RETENTION_MS,
  INBOUND_RETENTION_MS,
  OUTBOX_RETENTION_MS,
  PURGE_BATCH_SIZE,
  purgeExpired,
} from '../../src/maintenance/purge.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { clock, ids } from './fixtures/jobs.js';

/**
 * T02-036, T02-035: retention purges of idempotency records, outbox events, inbound events and
 * dead-letter items (S02-DR-045, S02-DR-097, S02-DR-098; S02 design §3.5).
 */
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

type InboundSeed = {
  readonly status: string;
  /** Days since it settled; settled statuses only. */
  readonly settledDaysAgo?: number;
  readonly consumer?: string;
  readonly ordering?: readonly [key: string, revision: number];
  readonly dlqItemId?: string;
};

/** An inbound row received 200 days ago. */
async function inboundRow(seed: InboundSeed): Promise<string> {
  const id = ids.next('ibe');
  await tdb.postgres.sql(
    `INSERT INTO kernel.inbound_events
       (id, tenant_id, source, consumer_key, dedupe_key, event_kind, status, ordering_key,
        ordering_revision, payload_hash, correlation_id, received_at, processed_at, dlq_item_id)
     VALUES ($1, $2, 'INTERNAL_EVENT', $3, $1, 'ProcedureCreated@1', $4, $5, $6, $7, $8,
             now() - interval '200 days', now() - make_interval(days => $9::int), $10)`,
    [
      id,
      tenant,
      seed.consumer ?? 'purge-board',
      seed.status,
      seed.ordering?.[0] ?? null,
      seed.ordering?.[1] ?? null,
      `sha256:${'b'.repeat(64)}`,
      CORRELATION,
      seed.settledDaysAgo ?? null,
      seed.dlqItemId ?? null,
    ],
  );
  return id;
}

const inboundIds = async () =>
  (await tdb.postgres.sql<{ id: string }>('SELECT id FROM kernel.inbound_events ORDER BY id')).map(
    (row) => row.id,
  );

type ItemSeed = {
  readonly status: string;
  /** Days since it was resolved or discarded; closed statuses only. */
  readonly closedDaysAgo?: number;
  /** `undefined`: a platform job's item. */
  readonly inboundEventId?: string;
};

/** A dead-letter item that failed 200 days ago. */
async function deadLetterItem(seed: ItemSeed): Promise<string> {
  const id = ids.next('dlq');
  const inbound = seed.inboundEventId !== undefined;
  const closed = seed.closedDaysAgo !== undefined;
  await tdb.postgres.sql(
    `INSERT INTO kernel.dead_letter_items
       (id, tenant_id, source_kind, task, inbound_event_id, original_payload, attempts,
        first_failed_at, last_failed_at, last_error_code, last_error_class, error_fingerprint,
        status, resolution_note, resolved_by, resolved_at, correlation_id, created_at, updated_at)
     VALUES ($1, $2, $3, 'purge.task', $4, '{}', 1, now() - interval '200 days',
             now() - interval '200 days', 'PERMANENT:GONE', 'PERMANENT', $5, $6, $7, $8,
             now() - make_interval(days => $9::int), $10, now() - interval '200 days', now())`,
    [
      id,
      inbound ? tenant : null,
      inbound ? 'INBOUND_EVENT' : 'JOB',
      seed.inboundEventId ?? null,
      `sha256:${'c'.repeat(64)}`,
      seed.status,
      seed.status === 'DISCARDED' ? 'No longer needed by anyone' : null,
      closed ? 'ops:purge-test' : null,
      seed.closedDaysAgo ?? null,
      CORRELATION,
    ],
  );
  return id;
}

/** A dead-lettered inbound row and its item, closed `closedDaysAgo` days ago when given. */
async function deadLetteredInbound(status: string, closedDaysAgo?: number) {
  const row = await inboundRow({ status: 'DEAD_LETTERED' });
  const item = await deadLetterItem({
    status,
    inboundEventId: row,
    ...(closedDaysAgo === undefined ? {} : { closedDaysAgo }),
  });
  await tdb.postgres.sql('UPDATE kernel.inbound_events SET dlq_item_id = $1 WHERE id = $2', [
    item,
    row,
  ]);
  return { row, item };
}

const itemIds = async () =>
  (
    await tdb.postgres.sql<{ id: string }>('SELECT id FROM kernel.dead_letter_items ORDER BY id')
  ).map((row) => row.id);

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

describe('inbound purge (S02-DR-098)', () => {
  beforeEach(async () => {
    await tdb.postgres.sql('DELETE FROM kernel.inbound_events');
    await tdb.postgres.sql('DELETE FROM kernel.dead_letter_items');
  });

  it('deletes settled rows after 30 days but the last processed revision per ordering key', async () => {
    const old = 40;
    const deleted = [
      await inboundRow({ status: 'IGNORED_DUPLICATE', settledDaysAgo: old }),
      await inboundRow({ status: 'IGNORED_STALE', settledDaysAgo: old }),
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: old }),
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: old, ordering: ['proc:p-1', 1] }),
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: old, ordering: ['proc:p-2', 5] }),
    ];
    const kept = [
      // The highest processed revision of proc:p-1, however old: the monotonic guard.
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: old, ordering: ['proc:p-1', 2] }),
      // Another consumer's guard for the same key.
      await inboundRow({
        status: 'PROCESSED',
        settledDaysAgo: old,
        consumer: 'purge-timers',
        ordering: ['proc:p-1', 1],
      }),
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: 10, ordering: ['proc:p-2', 6] }),
      await inboundRow({ status: 'PROCESSED', settledDaysAgo: 10 }),
      // Never settled: received 200 days ago, still never purged.
      await inboundRow({ status: 'RECEIVED' }),
      await inboundRow({ status: 'PROCESSING' }),
      await inboundRow({ status: 'FAILED' }),
    ];

    const result = await purgeExpired(tdb.db, clock, 'inbound_events');
    expect(result).toMatchObject({ target: 'inbound_events', deleted: deleted.length });
    expect(result.complete).toBe(true);
    expect(Date.parse(result.cutoff)).toBeLessThanOrEqual(Date.now() - INBOUND_RETENTION_MS);
    expect(await inboundIds()).toEqual(kept.sort());
  });

  it('deletes a dead-lettered row 30 days after its item was closed, never while it is open', async () => {
    const discarded = await deadLetteredInbound('DISCARDED', 40);
    const resolved = await deadLetteredInbound('RESOLVED', 40);
    const recent = await deadLetteredInbound('DISCARDED', 10);
    const open = await deadLetteredInbound('OPEN');
    const replaying = await deadLetteredInbound('REPLAYING');

    expect(await purgeExpired(tdb.db, clock, 'inbound_events')).toMatchObject({
      deleted: 2,
      complete: true,
    });
    expect(await inboundIds()).toEqual([recent.row, open.row, replaying.row].sort());
    // The items stay for their own 90 days.
    expect(await itemIds()).toEqual(
      [discarded.item, resolved.item, recent.item, open.item, replaying.item].sort(),
    );
  });

  it('works through settled and dead-lettered rows batch by batch', async () => {
    for (let i = 0; i < 3; i += 1) await inboundRow({ status: 'PROCESSED', settledDaysAgo: 40 });
    for (let i = 0; i < 2; i += 1) await deadLetteredInbound('DISCARDED', 40);

    expect(await purgeExpired(tdb.db, clock, 'inbound_events', { batchSize: 2 })).toMatchObject({
      deleted: 5,
      batches: 3,
      complete: true,
    });
    expect(await inboundIds()).toEqual([]);
  });
});

describe('dead-letter purge (S02 design §3.5)', () => {
  beforeEach(async () => {
    await tdb.postgres.sql('DELETE FROM kernel.dead_letter_items');
  });

  it('deletes RESOLVED and DISCARDED items 90 days after closing; keeps open ones', async () => {
    await deadLetterItem({ status: 'RESOLVED', closedDaysAgo: 100 });
    await deadLetterItem({ status: 'DISCARDED', closedDaysAgo: 100 });
    const kept = [
      await deadLetterItem({ status: 'RESOLVED', closedDaysAgo: 80 }),
      await deadLetterItem({ status: 'DISCARDED', closedDaysAgo: 80 }),
      // Failed 200 days ago and still waiting for a decision.
      await deadLetterItem({ status: 'OPEN' }),
      await deadLetterItem({ status: 'REPLAYING' }),
    ];

    const result = await purgeExpired(tdb.db, clock, 'dead_letter_items');
    expect(result).toMatchObject({ target: 'dead_letter_items', deleted: 2, complete: true });
    expect(Date.parse(result.cutoff)).toBeLessThanOrEqual(Date.now() - DEAD_LETTER_RETENTION_MS);
    expect(await itemIds()).toEqual(kept.sort());
  });

  it('skips items another transaction holds and purges them in a later run', async () => {
    const held = await deadLetterItem({ status: 'DISCARDED', closedDaysAgo: 100 });
    for (let i = 0; i < 3; i += 1) await deadLetterItem({ status: 'RESOLVED', closedDaysAgo: 100 });
    const holder = new pg.Client({ connectionString: tdb.postgres.adminUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM kernel.dead_letter_items WHERE id = $1 FOR UPDATE', [held]);
      const result = await purgeExpired(tdb.db, clock, 'dead_letter_items');
      expect(result).toMatchObject({ deleted: 3, complete: true, contended: false });
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    expect(await itemIds()).toEqual([held]);
    expect((await purgeExpired(tdb.db, clock, 'dead_letter_items')).deleted).toBe(1);
  });
});
