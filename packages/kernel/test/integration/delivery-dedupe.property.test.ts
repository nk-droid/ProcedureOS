import type { OutboxEventInput, TenantId } from '@procedureos/contracts';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../../src/db/tx.js';
import { OutboxPublisher } from '../../src/outbox/publisher.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import { SubscriptionRegistry, deliveryJob } from '../../src/outbox/subscriptions.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  DELIVERY_SQL,
  NOW,
  applyEffect,
  auditWriter,
  checkProperty,
  deliverRetrying,
  deliveryHarness,
  effectsOf,
  inBatches,
  ledgerOf,
  producer,
  started,
  writeEvents,
} from './fixtures/delivery.js';
import type { DeliveryHarness } from './fixtures/delivery.js';
import { clock, ids, jobDatabase, startRunner, waitFor } from './fixtures/jobs.js';

/**
 * T02-032, S02-AC-026 (NFR-REL-003, INV-08): however often a delivery runs or its event is
 * published again, the consumer's effect happens once and every extra delivery is counted as a
 * duplicate.
 */
let tdb: TestDatabase;
let h: DeliveryHarness;
const databases: Database[] = [];

/** Property runs; `POS_PROPERTY_RUNS` raises them for a soak. */
const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? '150');

const counting = (
  consumerKey: string,
  eventTypes: readonly ('ExecutionStarted' | 'TaskAssigned')[],
  ordering: 'NONE' | 'REVISION_MONOTONIC',
) =>
  subscribe({
    consumerKey,
    eventTypes,
    ordering,
    handler: (ctx, event) =>
      applyEffect(ctx.tx, ctx.trusted.tenantId, ctx.consumerKey, event.eventId),
  });

const CONSUMERS = ['run-board', 'run-timeline'] as const;
const consumers = new ConsumerRegistry()
  .register(counting('run-board', ['ExecutionStarted'], 'NONE'))
  .register(counting('run-timeline', ['ExecutionStarted'], 'REVISION_MONOTONIC'))
  .register(counting('task-relay', ['TaskAssigned'], 'NONE'))
  .seal();

const outcomesOf = (tenantId: TenantId) => h.outcomes.filter((o) => o.tenantId === tenantId);

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [DELIVERY_SQL] });
  h = deliveryHarness(tdb.db, consumers);
});

afterAll(async () => {
  await Promise.all(databases.map((db) => db.end()));
  await tdb.stop();
});

type Delivery = { readonly event: number; readonly consumer: (typeof CONSUMERS)[number] };

/** Events, and a shuffled schedule delivering each (event, consumer) pair one to three times. */
const schedules = fc.integer({ min: 1, max: 4 }).chain((events) => {
  const pairs: Delivery[] = Array.from({ length: events }, (_, event) =>
    CONSUMERS.map((consumer) => ({ event, consumer })),
  ).flat();
  return fc
    .array(fc.integer({ min: 1, max: 3 }), { minLength: pairs.length, maxLength: pairs.length })
    .chain((copies) => {
      const deliveries = pairs.flatMap((pair, i) =>
        Array.from({ length: copies[i] ?? 1 }, () => pair),
      );
      return fc.record({
        events: fc.constant(events),
        order: fc.shuffledSubarray(deliveries, { minLength: deliveries.length }),
        /** Deliveries started together, as concurrent workers would. */
        parallel: fc.integer({ min: 1, max: 3 }),
      });
    });
});

describe('re-run deliveries (S02-AC-026)', () => {
  it('apply each event once per consumer and count every other delivery as a duplicate', async () => {
    await checkProperty(
      fc.asyncProperty(schedules, async ({ events, order, parallel }) => {
        const tenantId = ids.next('tnt');
        const eventIds = await writeEvents(
          tdb,
          tenantId,
          Array.from({ length: events }, () => started()),
        );
        await inBatches(order, parallel, ({ event, consumer }) =>
          deliverRetrying(h, tenantId, { eventId: eventIds[event]!, consumerKey: consumer }),
        );

        const pairs = events * CONSUMERS.length;
        const effects = await effectsOf(tdb, tenantId);
        expect(effects).toHaveLength(pairs);
        expect(effects.every((effect) => effect.applied === 1)).toBe(true);
        const ledger = await ledgerOf(tdb, tenantId);
        expect(ledger.every((row) => row.status === 'PROCESSED')).toBe(true);
        for (const row of ledger) {
          const copies = order.filter(
            (d) => d.consumer === row.consumer_key && eventIds[d.event] === row.dedupe_key,
          ).length;
          expect(row.delivery_count).toBe(copies);
        }
        const outcomes = outcomesOf(tenantId);
        expect(outcomes.filter((o) => o.result === 'PROCESSED')).toHaveLength(pairs);
        // pos_event_duplicates_total grows by one per extra delivery.
        expect(outcomes.filter((o) => o.result === 'DUPLICATE')).toHaveLength(order.length - pairs);
      }),
      RUNS,
    );
  });

  it('record the event in the ledger with its kind, ordering and correlation', async () => {
    const tenantId = ids.next('tnt');
    const runId = ids.next('run');
    const ctx = producer(tenantId);
    const [eventId] = await writeEvents(tdb, tenantId, [started(runId)], ctx);
    for (const consumerKey of CONSUMERS)
      await h.deliver(tenantId, { eventId: eventId!, consumerKey });
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([
      {
        consumer_key: 'run-board',
        dedupe_key: eventId,
        event_kind: 'ExecutionStarted@1',
        status: 'PROCESSED',
        delivery_count: 1,
        ordering_key: null,
        correlation_id: ctx.correlationId,
      },
      {
        consumer_key: 'run-timeline',
        ordering_key: `execution:${runId}`,
        ordering_revision: '1',
      },
    ]);
  });
});

describe('re-published events and re-run jobs (S02-AC-026, end to end)', () => {
  it('reach the consumer once through the publisher and the runner', async () => {
    const subscriptions = new SubscriptionRegistry();
    for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
    subscriptions.seal();
    const publisher = new OutboxPublisher({
      db: tdb.db,
      scheduler: h.scheduler,
      subscriptions,
      audit: auditWriter(),
      deadLetters: {
        deadLetterEvent: () =>
          Promise.resolve({ dlqId: ids.next('dlq'), revision: 1, reopened: false }),
        resolvePublished: () => Promise.resolve([]),
      },
      clock,
    });
    const runnerDb = jobDatabase(tdb.postgres);
    databases.push(runnerDb);
    const jobs = await startRunner(tdb.postgres, runnerDb, h.tasks, { scheduler: h.scheduler });
    try {
      const tenantId = ids.next('tnt');
      const assignment: OutboxEventInput = {
        eventType: 'TaskAssigned',
        schemaVersion: 1,
        aggregate: { type: 'assignment', id: ids.next('asg'), revision: 1 },
        data: { assignmentId: ids.next('asg') },
        occurredAt: NOW,
      };
      const [eventId] = await writeEvents(tdb, tenantId, [assignment]);
      // The suite's earlier events were delivered in-process; keep them out of this batch.
      await tdb.postgres.sql(
        `UPDATE kernel.outbox_events SET status = 'PUBLISHED', published_at = now()
          WHERE status = 'PENDING' AND tenant_id <> $1`,
        [tenantId],
        'pos_kernel',
      );
      const resultsFor = () =>
        outcomesOf(tenantId)
          .filter((o) => o.consumerKey === 'task-relay')
          .map((o) => o.result);
      const settledAfter = (count: number) =>
        waitFor(() => (resultsFor().length >= count ? resultsFor() : undefined), 15_000);

      await publisher.publishOnce();
      expect(await settledAfter(1)).toEqual(['PROCESSED']);

      // Published again, e.g. after a replayed fan-out: the completed job's key is free again.
      await tdb.postgres.sql(
        "UPDATE kernel.outbox_events SET status = 'PENDING', published_at = NULL WHERE id = $1",
        [eventId],
        'pos_kernel',
      );
      await publisher.publishOnce();
      expect(await settledAfter(2)).toEqual(['PROCESSED', 'DUPLICATE']);

      // The same job run again, as Graphile does when a worker dies before completing it.
      const subscription = subscriptions.get('task-relay')!;
      await tdb.db.withTenantTx(producer(tenantId), {}, (tx) =>
        h.scheduler.schedule(
          tx,
          deliveryJob(subscription, { eventId: eventId!, tenantId, partitionKey: 'x' }),
        ),
      );
      expect(await settledAfter(3)).toEqual(['PROCESSED', 'DUPLICATE', 'DUPLICATE']);

      expect(await effectsOf(tdb, tenantId)).toEqual([
        { consumer_key: 'task-relay', event_id: eventId, applied: 1 },
      ]);
      expect(await ledgerOf(tdb, tenantId)).toMatchObject([
        { consumer_key: 'task-relay', status: 'PROCESSED', delivery_count: 3 },
      ]);
      expect(jobs.deadLetters.items).toEqual([]);
    } finally {
      await jobs.runner.stop();
    }
  });
});
