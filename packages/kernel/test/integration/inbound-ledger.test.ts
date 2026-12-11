import { sha256Of } from '@procedureos/contracts';
import type { TenantId, Tx } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { txClient } from '../../src/db/tx.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { InboundLedger } from '../../src/inbound/ledger.js';
import type { InboundReceipt } from '../../src/inbound/ledger.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-032: `kernel.inbound_events` and the ledger over it (S02 design §3.3, S02-DR-083/096/098). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const ledger = new InboundLedger({ ids });

const receipt = (overrides: Partial<InboundReceipt> = {}): InboundReceipt => ({
  source: 'INTERNAL_EVENT',
  consumerKey: 'run-board',
  dedupeKey: ids.next('obx'),
  eventKind: 'ExecutionStarted@1',
  payloadHash: sha256Of('event'),
  correlationId: ids.next('cor'),
  ...overrides,
});

const inTenant = <T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>) =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, fn);

type Row = {
  id: string;
  tenant_id: string;
  status: string;
  delivery_count: number;
  ordering_key: string | null;
  ordering_revision: string | null;
  processed_at: Date | null;
  revision: string;
};
const rowsOf = (tenantId: TenantId) =>
  tdb.postgres.sql<Row>(
    `SELECT id, tenant_id, status, delivery_count, ordering_key, ordering_revision::text,
            processed_at, revision::text
       FROM kernel.inbound_events WHERE tenant_id = $1 ORDER BY id`,
    [tenantId],
  );

const deferred = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('InboundLedger.receive (S02-DR-083)', () => {
  it('records a receipt once and counts every redelivery on that row', async () => {
    const tenantId = ids.next('tnt');
    const first = receipt({ ordering: { key: 'execution:run_1', revision: 3 } });

    const claim = await inTenant(tenantId, (tx) => ledger.receive(tx, first));
    const again = await inTenant(tenantId, (tx) => ledger.receive(tx, first));
    const third = await inTenant(tenantId, (tx) => ledger.receive(tx, first));

    expect(claim).toEqual({ duplicate: false, id: expect.stringMatching(/^ibe_/) as string });
    expect(again).toEqual({ duplicate: true, id: claim.id, status: 'RECEIVED', deliveryCount: 2 });
    expect(third).toMatchObject({ duplicate: true, deliveryCount: 3 });
    expect(await rowsOf(tenantId)).toMatchObject([
      {
        id: claim.id,
        tenant_id: tenantId,
        status: 'RECEIVED',
        delivery_count: 3,
        ordering_key: 'execution:run_1',
        ordering_revision: '3',
        processed_at: null,
      },
    ]);
  });

  it('keeps receipts of other consumers, sources and tenants apart', async () => {
    const tenantId = ids.next('tnt');
    const other = ids.next('tnt');
    const base = receipt();
    const claims = [
      await inTenant(tenantId, (tx) => ledger.receive(tx, base)),
      await inTenant(tenantId, (tx) =>
        ledger.receive(tx, { ...base, consumerKey: 'run-timeline' }),
      ),
      await inTenant(tenantId, (tx) => ledger.receive(tx, { ...base, source: 'RECONCILIATION' })),
      await inTenant(other, (tx) => ledger.receive(tx, base)),
    ];
    expect(claims.map((claim) => claim.duplicate)).toEqual([false, false, false, false]);
    expect(await rowsOf(tenantId)).toHaveLength(3);
    expect(await rowsOf(other)).toHaveLength(1);
  });

  it('makes a concurrent delivery wait for the first, then a duplicate or the owner', async () => {
    const tenantId = ids.next('tnt');
    for (const outcome of ['commit', 'rollback'] as const) {
      const same = receipt();
      const received = deferred();
      const release = deferred();
      const first = inTenant(tenantId, async (tx) => {
        await ledger.receive(tx, same);
        received.resolve();
        await release.promise;
        if (outcome === 'rollback') throw new Error('first delivery failed');
      }).catch((error: unknown) => error);
      await received.promise;
      let settled = false;
      const second = inTenant(tenantId, (tx) => ledger.receive(tx, same)).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
      release.resolve();
      await first;
      expect((await second).duplicate).toBe(outcome === 'commit');
    }
  });
});

describe('InboundLedger ordering (S02-DR-096)', () => {
  it('finds the highest PROCESSED revision per consumer and ordering key', async () => {
    const tenantId = ids.next('tnt');
    const key = 'procedure:prc_1';
    const record = (consumerKey: string, revision: number, orderingKey = key) =>
      inTenant(tenantId, (tx) =>
        ledger.receive(tx, receipt({ consumerKey, ordering: { key: orderingKey, revision } })),
      );

    expect(
      await inTenant(tenantId, (tx) => ledger.lastProcessedRevision(tx, 'run-board', key)),
    ).toBeNull();
    const two = await record('run-board', 2);
    const five = await record('run-board', 5);
    const seven = await record('run-board', 7);
    const nine = await record('run-timeline', 9);
    const elsewhere = await record('run-board', 11, 'procedure:prc_2');
    await inTenant(tenantId, async (tx) => {
      await ledger.settle(tx, two.id, 'PROCESSED');
      await ledger.settle(tx, five.id, 'PROCESSED');
      // Received or ignored rows do not count.
      await ledger.settle(tx, nine.id, 'PROCESSED');
      await ledger.settle(tx, elsewhere.id, 'PROCESSED');
    });
    await inTenant(tenantId, (tx) => ledger.settle(tx, seven.id, 'IGNORED_STALE'));

    const last = await inTenant(tenantId, async (tx) => [
      await ledger.lastProcessedRevision(tx, 'run-board', key),
      await ledger.lastProcessedRevision(tx, 'run-timeline', key),
      await ledger.lastProcessedRevision(tx, 'run-board', 'procedure:prc_3'),
    ]);
    expect(last).toEqual([5, 9, null]);
    // Another tenant sees none of it.
    expect(
      await inTenant(ids.next('tnt'), (tx) => ledger.lastProcessedRevision(tx, 'run-board', key)),
    ).toBeNull();
    const settled = await rowsOf(tenantId);
    expect(settled.filter((row) => row.processed_at !== null)).toHaveLength(5);
    expect(settled.find((row) => row.id === seven.id)).toMatchObject({
      status: 'IGNORED_STALE',
      revision: '2',
    });
  });

  it('serializes transactions on one ordering key, not on others', async () => {
    const tenantId = ids.next('tnt');
    const holding = deferred();
    const release = deferred();
    const holder = inTenant(tenantId, async (tx) => {
      await ledger.lockOrdering(tx, 'run-board', 'procedure:prc_1');
      holding.resolve();
      await release.promise;
    });
    await holding.promise;
    await inTenant(tenantId, (tx) => ledger.lockOrdering(tx, 'run-board', 'procedure:prc_2'));
    await inTenant(tenantId, (tx) => ledger.lockOrdering(tx, 'run-timeline', 'procedure:prc_1'));
    await inTenant(ids.next('tnt'), (tx) =>
      ledger.lockOrdering(tx, 'run-board', 'procedure:prc_1'),
    );
    let acquired = false;
    const waiter = inTenant(tenantId, (tx) =>
      ledger.lockOrdering(tx, 'run-board', 'procedure:prc_1'),
    ).then(() => {
      acquired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(acquired).toBe(false);
    release.resolve();
    await Promise.all([holder, waiter]);
    expect(acquired).toBe(true);
  });
});

describe('kernel.inbound_events', () => {
  const seed = async (tenantId: TenantId) => {
    const claim = await inTenant(tenantId, (tx) => ledger.receive(tx, receipt()));
    return claim.id;
  };
  const asApp = (tenantId: TenantId, text: string, params: unknown[]) =>
    inTenant(tenantId, (tx) => txClient(tx).query(text, params));

  it('lets pos_app change only the processing columns', async () => {
    const tenantId = ids.next('tnt');
    const id = await seed(tenantId);
    await expect(
      asApp(tenantId, "UPDATE kernel.inbound_events SET dedupe_key = 'other' WHERE id = $1", [id]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asApp(tenantId, 'DELETE FROM kernel.inbound_events WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: '42501' });
    await asApp(
      tenantId,
      `UPDATE kernel.inbound_events
          SET status = 'FAILED', last_error_code = 'INTERNAL_ERROR', revision = revision + 1
        WHERE id = $1`,
      [id],
    );
    // The trigger holds even roles with full UPDATE to the processing columns.
    await expect(
      tdb.postgres.sql('UPDATE kernel.inbound_events SET payload_hash = $2 WHERE id = $1', [
        id,
        sha256Of('changed'),
      ]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'POS_IMMUTABLE_COLUMN' });
    expect(await rowsOf(tenantId)).toMatchObject([{ status: 'FAILED', revision: '2' }]);
  });

  it('lets pos_kernel read and purge every tenant', async () => {
    const first = ids.next('tnt');
    const second = ids.next('tnt');
    const seeded = [await seed(first), await seed(second)];
    const seen = await tdb.postgres.sql<{ id: string }>(
      'SELECT id FROM kernel.inbound_events WHERE id = ANY ($1::text[]) ORDER BY id',
      [seeded],
      'pos_kernel',
    );
    expect(seen.map((row) => row.id)).toEqual([...seeded].sort());
    await tdb.postgres.sql(
      'DELETE FROM kernel.inbound_events WHERE id = ANY ($1::text[])',
      [seeded],
      'pos_kernel',
    );
    expect([...(await rowsOf(first)), ...(await rowsOf(second))]).toEqual([]);
  });

  it.each([
    ['a settled row without processed_at', { status: 'PROCESSED' }, 'inbound_settled_ck'],
    ['a received row with processed_at', { processed_at: new Date() }, 'inbound_settled_ck'],
    ['a dedupe key with spaces', { dedupe_key: 'a b' }, 'inbound_dedupe_key_ck'],
    ['an ordering key without a revision', { ordering_key: 'x' }, 'inbound_ordering_ck'],
    ['an unknown status', { status: 'DONE' }, 'inbound_status_ck'],
  ])('rejects %s', async (_case, overrides, constraint) => {
    const values: Record<string, unknown> = {
      id: ids.next('ibe'),
      tenant_id: ids.next('tnt'),
      source: 'INTERNAL_EVENT',
      consumer_key: 'run-board',
      dedupe_key: ids.next('obx'),
      event_kind: 'ExecutionStarted@1',
      payload_hash: sha256Of('event'),
      correlation_id: ids.next('cor'),
      ...overrides,
    };
    const columns = Object.keys(values);
    const placeholders = columns.map((_, i) => '$' + String(i + 1));
    await expect(
      tdb.postgres.sql(
        `INSERT INTO kernel.inbound_events (${columns.join(', ')})
         VALUES (${placeholders.join(', ')})`,
        Object.values(values),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint });
  });
});
