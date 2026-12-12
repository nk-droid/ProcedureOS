import { sha256Canonical } from '@procedureos/contracts';
import type { TenantId, TrustedContext, UnboundContext } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { txClient } from '../../src/db/tx.js';
import type { ProvisioningTx } from '../../src/db/tx.js';
import { ForgeEventRegistry } from '../../src/inbound/forge-events.js';
import type { ForgeEventKind, LifecycleEvent } from '../../src/inbound/forge-events.js';
import { ForgeEventIngress } from '../../src/inbound/ingress.js';
import { TaskRegistry, defineTask } from '../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  TEST_FORGE_EVENT_KIND,
  TEST_FORGE_EVENT_TASK,
  testForgeEventKind,
  testForgeEventTask,
} from '../../src/testing/forge-events.js';
import type { ProcessedTestEvent } from '../../src/testing/forge-events.js';
import { ids, startRunner, waitFor } from './fixtures/jobs.js';

/**
 * T02-038: Forge event ingress without HTTP (S02 design §5.11; S02-DR-095/096, S02-AC-034,
 * NFR-REL-003). A product event's ledger row and processor job commit together, once; a lifecycle
 * event is recorded in the transaction its handler bound to a tenant.
 */
let tdb: TestDatabase;

const processed: ProcessedTestEvent[] = [];
const Bulky = z.strictObject({ values: z.array(z.number().int().min(0).max(9)).max(40_000) });
const tasks = new TaskRegistry()
  .register(testForgeEventTask((event) => processed.push(event)))
  .register(
    defineTask({
      key: 'test.bulky.process',
      payload: z.strictObject({ inboundId: z.string().max(40) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    }),
  )
  .seal();

/** What the lifecycle stand-in for S03's handler does with each event. */
type Binding = {
  tenantId: TenantId | null;
  seen: LifecycleEvent<unknown>[];
  unboundRows: number[];
};
const binding: Binding = { tenantId: null, seen: [], unboundRows: [] };

const registry = new ForgeEventRegistry()
  .registerForgeEventKind(testForgeEventKind())
  .registerForgeEventKind({
    kind: 'test-bulky',
    schema: Bulky,
    processorTask: 'test.bulky.process',
    dedupeKey: () => undefined,
  })
  .registerLifecycleKind({
    kind: 'lifecycle-installed',
    schema: z.strictObject({
      eventId: z.string().max(64).optional(),
      appVersion: z.string().max(20),
    }),
    dedupeKey: (payload) => payload.eventId,
    handle: async (utx: ProvisioningTx, event) => {
      binding.seen.push(event);
      const { rows } = await txClient(utx.unbound).query<{ n: string }>(
        'SELECT count(*)::text AS n FROM kernel.inbound_events',
      );
      binding.unboundRows.push(Number(rows[0]?.n));
      if (binding.tenantId !== null) await utx.bindTenant(binding.tenantId);
    },
  })
  .seal(tasks);

const kind = (name: string): ForgeEventKind => {
  const found = registry.get(name);
  if (found === undefined) throw new Error(`${name} is not registered`);
  return found;
};

let ingress: ForgeEventIngress;

const productContext = (tenantId: TenantId): TrustedContext =>
  trustedContext({
    tenantId,
    principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' },
    surface: 'PRODUCT_TRIGGER',
    tokens: { user: false, app: true },
    correlationId: ids.next('cor'),
  });

const lifecycleContext = (): UnboundContext => {
  const rest: Omit<TrustedContext, 'tenantId'> & { tenantId?: TenantId } = trustedContext({
    correlationId: ids.next('cor'),
  });
  delete rest.tenantId;
  return { ...rest, principal: { type: 'APP', reason: 'LIFECYCLE' }, surface: 'LIFECYCLE' };
};

const INSTALLATION = {
  cloudId: 'cloud-0001',
  environmentId: 'env-dev-0001',
  installationId: 'installation-0001',
  appId: 'ari:cloud:ecosystem::app/test',
  moduleType: 'jira:lifecycleTrigger',
};

const processedOf = (pageId: string, revision: number) =>
  processed.find((e) => e.payload?.['pageId'] === pageId && e.ordering?.revision === revision);

const receive = (tenantId: TenantId, body: unknown, name = TEST_FORGE_EVENT_KIND) =>
  ingress.receive(productContext(tenantId), kind(name), body);

type LedgerRow = {
  id: string;
  consumer_key: string;
  dedupe_key: string;
  event_kind: string;
  status: string;
  delivery_count: number;
  ordering_key: string | null;
  ordering_revision: string | null;
  payload: unknown;
  payload_hash: string;
  correlation_id: string;
};

const ledgerOf = (tenantId: TenantId) =>
  tdb.postgres.sql<LedgerRow>(
    `SELECT id, consumer_key, dedupe_key, event_kind, status, delivery_count, ordering_key,
            ordering_revision::text, payload, payload_hash, correlation_id
       FROM kernel.inbound_events WHERE tenant_id = $1 ORDER BY received_at, id`,
    [tenantId],
  );

const jobsOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{ task: string; key: string; data: unknown }>(
    `SELECT t.identifier AS task, j.key, j.payload -> 'data' AS data
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE j.key LIKE $1 ORDER BY j.id`,
    [`${tenantId}:%`],
    'pos_kernel',
  );

beforeAll(async () => {
  tdb = await createTestDatabase();
  ingress = new ForgeEventIngress({
    db: tdb.db,
    scheduler: new KernelJobScheduler({ tasks, ids }),
    ids,
  });
});

afterAll(async () => {
  await tdb.stop();
});

describe('product events (S02-DR-095)', () => {
  it('records the first delivery and schedules one processor job in the same transaction', async () => {
    const tenantId = ids.next('tnt');
    const body = { deliveryId: 'dlv-0001', pageId: '42', version: 3 };

    const first = await receive(tenantId, body);
    expect(first).toEqual({
      result: 'ACCEPTED',
      receipt: {
        tenantId,
        inboundId: expect.stringMatching(/^ibe_/) as string,
        duplicate: false,
        deliveryCount: 1,
      },
    });
    if (first.result !== 'ACCEPTED') throw new Error('expected ACCEPTED');
    const { inboundId } = first.receipt;
    expect(await ledgerOf(tenantId)).toEqual([
      {
        id: inboundId,
        consumer_key: 'forge:test-page-updated',
        dedupe_key: 'dlv-0001',
        event_kind: TEST_FORGE_EVENT_KIND,
        status: 'RECEIVED',
        delivery_count: 1,
        ordering_key: 'test_page:42',
        ordering_revision: '3',
        payload: body,
        payload_hash: sha256Canonical(body),
        correlation_id: expect.stringMatching(/^cor_/) as string,
      },
    ]);
    expect(await jobsOf(tenantId)).toEqual([
      { task: TEST_FORGE_EVENT_TASK, key: `${tenantId}:inbound:${inboundId}`, data: { inboundId } },
    ]);
  });

  it('answers a redelivery as a duplicate: delivery_count + 1, still one job (S02-AC-034)', async () => {
    const tenantId = ids.next('tnt');
    const body = { deliveryId: 'dlv-0002', pageId: '42', version: 3 };
    const first = await receive(tenantId, body);
    const again = await receive(tenantId, body);
    const third = await receive(tenantId, body);

    if (first.result !== 'ACCEPTED') throw new Error('expected ACCEPTED');
    expect(again).toEqual({
      result: 'DUPLICATE',
      receipt: { tenantId, inboundId: first.receipt.inboundId, duplicate: true, deliveryCount: 2 },
    });
    expect(third).toMatchObject({ result: 'DUPLICATE', receipt: { deliveryCount: 3 } });
    expect(await ledgerOf(tenantId)).toMatchObject([{ delivery_count: 3, status: 'RECEIVED' }]);
    expect(await jobsOf(tenantId)).toHaveLength(1);
  });

  it('records one of 12 concurrent deliveries of the same event', async () => {
    const tenantId = ids.next('tnt');
    const body = { deliveryId: 'dlv-0003', pageId: '7', version: 1 };
    const outcomes = await Promise.all(Array.from({ length: 12 }, () => receive(tenantId, body)));

    expect(outcomes.filter((o) => o.result === 'ACCEPTED')).toHaveLength(1);
    expect(outcomes.filter((o) => o.result === 'DUPLICATE')).toHaveLength(11);
    expect(await ledgerOf(tenantId)).toMatchObject([{ delivery_count: 12 }]);
    expect(await jobsOf(tenantId)).toHaveLength(1);
  });

  it('deduplicates by the payload hash without a platform ID (E-19)', async () => {
    const tenantId = ids.next('tnt');
    const body = { pageId: '42', version: 3 };
    expect((await receive(tenantId, body)).result).toBe('ACCEPTED');
    // The same content in another key order is the same event.
    expect((await receive(tenantId, { version: 3, pageId: '42' })).result).toBe('DUPLICATE');
    // A distinguishing field (here the version) makes a distinct event.
    expect((await receive(tenantId, { pageId: '42', version: 4 })).result).toBe('ACCEPTED');

    const rows = await ledgerOf(tenantId);
    expect(rows.map((row) => [row.dedupe_key, row.delivery_count])).toEqual([
      [sha256Canonical(body), 2],
      [sha256Canonical({ pageId: '42', version: 4 }), 1],
    ]);
    expect(await jobsOf(tenantId)).toHaveLength(2);
  });

  it('keeps distinct platform IDs distinct even for identical payloads', async () => {
    const tenantId = ids.next('tnt');
    await receive(tenantId, { deliveryId: 'dlv-a', pageId: '1', version: 1 });
    await receive(tenantId, { deliveryId: 'dlv-b', pageId: '1', version: 1 });
    expect((await ledgerOf(tenantId)).map((row) => row.dedupe_key)).toEqual(['dlv-a', 'dlv-b']);
  });

  it('records nothing for an invalid payload', async () => {
    const tenantId = ids.next('tnt');
    const outcome = await receive(tenantId, { pageId: 'x', version: 1, tenantId: 'tnt_other' });
    expect(outcome).toEqual({
      result: 'REJECTED',
      fieldErrors: [
        expect.objectContaining({ path: 'pageId', code: 'INVALID_FORMAT' }),
        expect.objectContaining({ path: 'tenantId', code: 'UNRECOGNIZED_KEY' }),
      ],
    });
    expect(await ledgerOf(tenantId)).toEqual([]);
    expect(await jobsOf(tenantId)).toEqual([]);
  });

  it('refuses a payload whose stored form exceeds the ledger limit, recording nothing', async () => {
    const tenantId = ids.next('tnt');
    // 60,000 bytes of JSON; jsonb's text form spaces every comma, past 64 KiB.
    const outcome = await receive(tenantId, { values: Array(30_000).fill(0) }, 'test-bulky');
    expect(outcome).toEqual({
      result: 'REJECTED',
      fieldErrors: [expect.objectContaining({ path: '', code: 'PAYLOAD_TOO_LARGE' })],
    });
    expect(await ledgerOf(tenantId)).toEqual([]);
    expect(await jobsOf(tenantId)).toEqual([]);
  });

  it('hands the row to the processor, which settles it and ignores older versions', async () => {
    const tenantId = ids.next('tnt');
    const harness = await startRunner(tdb.postgres, tdb.db, tasks);
    try {
      const newer = await receive(tenantId, { pageId: '9', version: 5 });
      await waitFor(() => processedOf('9', 5), 10_000, 'version 5 processed');
      const older = await receive(tenantId, { pageId: '9', version: 4 });
      await waitFor(() => processedOf('9', 4), 10_000, 'version 4 processed');
      if (newer.result !== 'ACCEPTED' || older.result !== 'ACCEPTED') {
        throw new Error('expected new events');
      }

      expect((await ledgerOf(tenantId)).map((row) => [row.ordering_revision, row.status])).toEqual([
        ['5', 'PROCESSED'],
        ['4', 'IGNORED_STALE'],
      ]);
      expect(
        processed
          .filter((event) => event.payload?.['pageId'] === '9')
          .map((event) => [event.id, event.settled]),
      ).toEqual([
        [newer.receipt.inboundId, 'PROCESSED'],
        [older.receipt.inboundId, 'IGNORED_STALE'],
      ]);
    } finally {
      await harness.runner.stop();
    }
  });
});

describe('lifecycle events (PA-S02-05)', () => {
  const installed = (body: unknown) =>
    ingress.receiveLifecycle(lifecycleContext(), INSTALLATION, kind('lifecycle-installed'), body);

  it('runs the handler unbound, then records the receipt processed in the bound transaction', async () => {
    const tenantId = ids.next('tnt');
    binding.tenantId = tenantId;
    binding.seen = [];
    binding.unboundRows = [];

    const outcome = await installed({ eventId: 'evt-0001', appVersion: '1.2.0' });
    expect(outcome).toEqual({
      result: 'ACCEPTED',
      receipt: {
        tenantId,
        inboundId: expect.stringMatching(/^ibe_/) as string,
        duplicate: false,
        deliveryCount: 1,
      },
    });
    expect(binding.seen).toEqual([
      {
        kind: 'lifecycle-installed',
        payload: { eventId: 'evt-0001', appVersion: '1.2.0' },
        context: expect.objectContaining({
          surface: 'LIFECYCLE',
          principal: { type: 'APP', reason: 'LIFECYCLE' },
        }) as UnboundContext,
        installation: INSTALLATION,
      },
    ]);
    expect(binding.seen[0]?.context).not.toHaveProperty('tenantId');
    // Before binding, row-level security shows the handler no tenant's rows.
    expect(binding.unboundRows).toEqual([0]);
    expect(await ledgerOf(tenantId)).toMatchObject([
      {
        consumer_key: 'forge:lifecycle-installed',
        dedupe_key: 'evt-0001',
        status: 'PROCESSED',
        delivery_count: 1,
      },
    ]);
    expect(await jobsOf(tenantId)).toEqual([]);
  });

  it('answers a replay as a duplicate after running the idempotent handler again (E-20)', async () => {
    const tenantId = ids.next('tnt');
    binding.tenantId = tenantId;
    binding.seen = [];
    const body = { appVersion: '1.2.0' };

    expect((await installed(body)).result).toBe('ACCEPTED');
    expect(await installed(body)).toMatchObject({
      result: 'DUPLICATE',
      receipt: { tenantId, duplicate: true, deliveryCount: 2 },
    });
    expect(binding.seen).toHaveLength(2);
    expect(await ledgerOf(tenantId)).toMatchObject([
      { dedupe_key: sha256Canonical(body), status: 'PROCESSED', delivery_count: 2 },
    ]);
  });

  it('refuses the event and records nothing when the handler binds no tenant', async () => {
    binding.tenantId = null;
    const before = await tdb.postgres.sql('SELECT id FROM kernel.inbound_events');
    expect(await installed({ appVersion: '1.2.0' })).toEqual({ result: 'REFUSED' });
    expect(await tdb.postgres.sql('SELECT id FROM kernel.inbound_events')).toHaveLength(
      before.length,
    );
  });

  it('records nothing for an invalid payload and never runs the handler', async () => {
    binding.tenantId = ids.next('tnt');
    binding.seen = [];
    const outcome = await installed({ appVersion: 7 });
    expect(outcome).toMatchObject({ result: 'REJECTED' });
    expect(binding.seen).toEqual([]);
  });

  it('keeps the kinds apart', async () => {
    const tenantId = ids.next('tnt');
    await expect(
      ingress.receive(productContext(tenantId), kind('lifecycle-installed'), {}),
    ).rejects.toMatchObject({ invariant: 'forge_events.lifecycle_kind' });
    await expect(
      ingress.receiveLifecycle(lifecycleContext(), INSTALLATION, kind(TEST_FORGE_EVENT_KIND), {}),
    ).rejects.toMatchObject({ invariant: 'forge_events.product_kind' });
  });
});
