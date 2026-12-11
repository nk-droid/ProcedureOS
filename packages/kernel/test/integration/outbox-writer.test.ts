import { buildEventRegistry, canonicalize, defineEvent } from '@procedureos/contracts';
import type { Instant, OutboxEventInput, TrustedContext } from '@procedureos/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { KernelOutboxWriter } from '../../src/outbox/writer.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-030: transactional outbox writes (S02-DR-080, S02-AC-025 part, E-07, E-08). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantId = ids.next('tnt');
const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const LIMIT = 1_024;

const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64), tags: z.array(z.string().max(512)) }),
  maxBytes: LIMIT,
});

const writer = new KernelOutboxWriter({ ids, events: buildEventRegistry([ProcedureCreated]) });

const ctx = (): TrustedContext =>
  trustedContext({ tenantId, correlationId: ids.next('cor'), causationId: 'evt:test' });

const created = (overrides: Partial<OutboxEventInput> = {}): OutboxEventInput => {
  const procedureId = ids.next('prc');
  return {
    eventType: 'ProcedureCreated',
    schemaVersion: 1,
    aggregate: { type: 'procedure', id: procedureId, revision: 1 },
    data: { procedureId, tags: [] },
    occurredAt: NOW,
    ...overrides,
  };
};

type StoredRow = {
  id: string;
  status: string;
  partition_key: string;
  correlation_id: string;
  causation_id: string | null;
  data_origin: string;
  envelope: Record<string, unknown>;
  envelope_bytes: number;
};

const stored = (id: string) =>
  tdb.postgres.sql<StoredRow>('SELECT * FROM kernel.outbox_events WHERE id = $1', [id]);

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('KernelOutboxWriter', () => {
  it('stores a strict PENDING envelope with the transaction identity', async () => {
    const context = ctx();
    const event = created();
    const id = await tdb.db.withTenantTx(context, {}, (tx) => writer.enqueue(tx, event));
    const [row] = await stored(id);
    expect(row).toMatchObject({
      status: 'PENDING',
      partition_key: `procedure:${event.aggregate.id}`,
      correlation_id: context.correlationId,
      causation_id: 'evt:test',
      data_origin: 'LIVE',
    });
    expect(row?.envelope).toEqual({
      eventId: id,
      eventType: 'ProcedureCreated',
      schemaVersion: '1',
      tenantId,
      aggregate: event.aggregate,
      occurredAt: NOW,
      correlationId: context.correlationId,
      causationId: 'evt:test',
      dataOrigin: 'LIVE',
      data: event.data,
    });
    expect(row?.envelope_bytes).toBe(Buffer.byteLength(canonicalize(row?.envelope), 'utf8'));
  });

  it('leaves nothing behind when the transaction rolls back', async () => {
    let id = '';
    await expect(
      tdb.db.withTenantTx(ctx(), {}, async (tx) => {
        id = await writer.enqueue(tx, created());
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    expect(id).toMatch(/^obx_/);
    expect(await stored(id)).toEqual([]);
  });

  it.each([
    ['a foreign tenant (E-07)', { tenantId: ids.next('tnt') }, 'outbox.tenant_mismatch'],
    ['an unknown type (E-08)', { eventType: 'ProcedureDeleted' }, 'outbox.unknown_event'],
    ['an unknown version (E-08)', { schemaVersion: 2 }, 'outbox.unknown_event'],
    ['invalid data', { data: { procedureId: 'p', tags: [], body: 'x' } }, 'outbox.invalid_event'],
  ] as const)('refuses %s before inserting', async (_name, overrides, invariant) => {
    const before = await tdb.postgres.sql<{ n: string }>(
      'SELECT count(*) AS n FROM kernel.outbox_events',
    );
    await expect(
      tdb.db.withTenantTx(ctx(), {}, (tx) => writer.enqueue(tx, created(overrides))),
    ).rejects.toMatchObject({ name: 'KernelInvariantError', invariant });
    expect(
      await tdb.postgres.sql<{ n: string }>('SELECT count(*) AS n FROM kernel.outbox_events'),
    ).toEqual(before);
  });

  it('accepts an envelope of exactly the size limit and refuses one byte more', async () => {
    const probe = created();
    const base = Buffer.byteLength(
      canonicalize(
        ProcedureCreated.build({
          eventId: ids.next('obx'),
          tenantId,
          aggregate: probe.aggregate,
          occurredAt: NOW,
          correlationId: ids.next('cor'),
          causationId: 'evt:test',
          dataOrigin: 'LIVE',
          data: { procedureId: probe.aggregate.id, tags: ['', ''] },
        }),
      ),
      'utf8',
    );
    const padded = (extra: number) => {
      const fill = LIMIT - base + extra;
      const half = Math.floor(fill / 2);
      return created({
        aggregate: probe.aggregate,
        data: {
          procedureId: probe.aggregate.id,
          tags: ['x'.repeat(half), 'y'.repeat(fill - half)],
        },
      });
    };
    const id = await tdb.db.withTenantTx(ctx(), {}, (tx) => writer.enqueue(tx, padded(0)));
    expect((await stored(id))[0]?.envelope_bytes).toBe(LIMIT);
    await expect(
      tdb.db.withTenantTx(ctx(), {}, (tx) => writer.enqueue(tx, padded(1))),
    ).rejects.toMatchObject({ invariant: 'outbox.event_too_large' });
  });

  it('writes 100 events in order with one statement and one notification', async () => {
    const listener = new pg.Client({ connectionString: tdb.postgres.url('pos_kernel') });
    await listener.connect();
    const notifications: string[] = [];
    listener.on('notification', (message) => notifications.push(message.channel));
    await listener.query('LISTEN pos_outbox');
    try {
      const events = Array.from({ length: 100 }, () => created());
      const written = await tdb.db.withTenantTx(ctx(), {}, (tx) => writer.enqueueMany(tx, events));
      const rows = await tdb.postgres.sql<{ id: string }>(
        'SELECT id FROM kernel.outbox_events WHERE id = ANY($1) ORDER BY seq',
        [written],
      );
      expect(rows.map((r) => r.id)).toEqual(written);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(notifications).toEqual(['pos_outbox']);
    } finally {
      await listener.end();
    }
  });

  it('lets pos_kernel change only status columns', async () => {
    const id = await tdb.db.withTenantTx(ctx(), {}, (tx) => writer.enqueue(tx, created()));
    await tdb.postgres.sql(
      "UPDATE kernel.outbox_events SET status = 'PUBLISHED', published_at = now() WHERE id = $1",
      [id],
      'pos_kernel',
    );
    await expect(
      tdb.postgres.sql(
        "UPDATE kernel.outbox_events SET envelope = '{}' WHERE id = $1",
        [id],
        'pos_kernel',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      tdb.postgres.sql(
        "UPDATE kernel.outbox_events SET status = 'PENDING' WHERE id = $1",
        [id],
        'pos_app',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect((await stored(id))[0]?.status).toBe('PUBLISHED');
  });
});
