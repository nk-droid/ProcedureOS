import type { PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { txClient } from '../../src/db/tx.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  DELIVERY_SQL,
  checkProperty,
  deliverRetrying,
  deliveryHarness,
  inBatches,
  ledgerOf,
  project,
  projectionOf,
  stateChanged,
  writeEvents,
} from './fixtures/delivery.js';
import type { DeliveryHarness, LedgerRow } from './fixtures/delivery.js';
import { ids } from './fixtures/jobs.js';

/**
 * T02-032, S02-AC-027 (S02-DR-083): a `REVISION_MONOTONIC` consumer that receives an aggregate's
 * revisions in any order, some more than once, ends in the state in-order delivery gives; every
 * revision at or below one it already processed is recorded as `IGNORED_STALE` and not handled.
 */
let tdb: TestDatabase;
let h: DeliveryHarness;

const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? '200');
const REVISIONS = [1, 2, 3, 4, 5] as const;

/** Handlers that saw a revision at or below the projection's: none may. */
const regressions: string[] = [];

async function projectedRevision(tx: Tx, tenantId: TenantId, runId: string) {
  const result = await txClient(tx).query<{ revision: string }>(
    `SELECT revision::text FROM public.it_delivery_projection
      WHERE tenant_id = $1 AND aggregate_id = $2`,
    [tenantId, runId],
  );
  const row = result.rows[0];
  return row === undefined ? null : Number(row.revision);
}

const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: 'run-state',
      eventTypes: ['ExecutionStateChanged'],
      ordering: 'REVISION_MONOTONIC',
      handler: async (ctx, event) => {
        const { runId, state } = event.data as { runId: string; state: string };
        const tenantId = ctx.trusted.tenantId;
        const current = await projectedRevision(ctx.tx, tenantId, runId);
        if (current !== null && current >= event.aggregate.revision)
          regressions.push(event.eventId);
        await project(ctx.tx, tenantId, runId, event.aggregate.revision, state);
      },
    }),
  )
  .register(
    subscribe({
      consumerKey: 'run-feed',
      eventTypes: ['ExecutionStateChanged'],
      ordering: 'NONE',
      handler: async (ctx, event) => {
        const { runId, state } = event.data as { runId: string; state: string };
        await project(
          ctx.tx,
          ctx.trusted.tenantId,
          `feed:${runId}`,
          event.aggregate.revision,
          state,
        );
      },
    }),
  )
  .seal();

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [DELIVERY_SQL] });
  h = deliveryHarness(tdb.db, consumers);
});

afterAll(async () => {
  await tdb.stop();
});

type Arrival = { readonly run: number; readonly revision: number };

/** One or two runs, each with revisions 1..5; each event arrives once or twice, shuffled. */
const arrivals = fc
  .record({
    runs: fc.integer({ min: 1, max: 2 }),
    copies: fc.array(fc.integer({ min: 1, max: 2 }), { minLength: 10, maxLength: 10 }),
  })
  .chain(({ runs, copies }) => {
    const all: Arrival[] = [];
    for (let run = 0; run < runs; run += 1) {
      for (const revision of REVISIONS) {
        const n = copies[run * REVISIONS.length + revision - 1] ?? 1;
        for (let i = 0; i < n; i += 1) all.push({ run, revision });
      }
    }
    return fc.record({
      runs: fc.constant(runs),
      order: fc.shuffledSubarray(all, { minLength: all.length }),
    });
  });

type Written = {
  readonly tenantId: TenantId;
  readonly runIds: string[];
  /** Event IDs by run, then revision − 1. */
  readonly eventIds: PrefixedId<'obx'>[][];
};

async function writeRuns(runs: number): Promise<Written> {
  const tenantId = ids.next('tnt');
  const runIds = Array.from({ length: runs }, () => ids.next('run'));
  const eventIds: PrefixedId<'obx'>[][] = [];
  for (const runId of runIds) {
    eventIds.push(
      await writeEvents(
        tdb,
        tenantId,
        REVISIONS.map((revision) => stateChanged(runId, revision)),
      ),
    );
  }
  return { tenantId, runIds, eventIds };
}

/** Retried after a lock or statement timeout, as the runner does; see `deliverRetrying`. */
const deliver = (w: Written, { run, revision }: Arrival, consumerKey = 'run-state') =>
  deliverRetrying(h, w.tenantId, { eventId: w.eventIds[run]![revision - 1]!, consumerKey });

const ledgerFor = async (w: Written, consumerKey = 'run-state') =>
  new Map(
    (await ledgerOf(tdb, w.tenantId))
      .filter((row) => row.consumer_key === consumerKey)
      .map((row): [string, LedgerRow] => [row.dedupe_key, row]),
  );

/** Every run ends where delivering revisions 1..5 in order ends. */
async function expectInOrderState(w: Written) {
  expect(await projectionOf(tdb, w.tenantId)).toEqual(
    w.runIds
      .map((runId) => ({ aggregate_id: runId, revision: '5', state: 'S5' }))
      .sort((a, b) => a.aggregate_id.localeCompare(b.aggregate_id)),
  );
}

describe('revisions in any order (S02-AC-027)', () => {
  it('converge to the in-order state and ignore the stale ones', async () => {
    await checkProperty(
      fc.asyncProperty(arrivals, async ({ runs, order }) => {
        const w = await writeRuns(runs);
        for (const arrival of order) await deliver(w, arrival);

        await expectInOrderState(w);
        // The model: an event's first arrival is processed when its revision is above every one
        // processed before it for the same run; later arrivals are duplicates.
        const highest = new Map<number, number>();
        const expected = new Map<string, { status: string; count: number }>();
        for (const { run, revision } of order) {
          const eventId = w.eventIds[run]![revision - 1]!;
          const seen = expected.get(eventId);
          if (seen !== undefined) {
            seen.count += 1;
            continue;
          }
          const processed = revision > (highest.get(run) ?? 0);
          if (processed) highest.set(run, revision);
          expected.set(eventId, { status: processed ? 'PROCESSED' : 'IGNORED_STALE', count: 1 });
        }
        const ledger = await ledgerFor(w);
        expect(ledger.size).toBe(expected.size);
        for (const [eventId, { status, count }] of expected) {
          expect(ledger.get(eventId)).toMatchObject({ status, delivery_count: count });
          expect(ledger.get(eventId)?.processed_at).toBeInstanceOf(Date);
        }

        const outcomes = h.outcomes.filter((o) => o.tenantId === w.tenantId);
        const stale = [...expected.values()].filter((e) => e.status === 'IGNORED_STALE');
        expect(outcomes.filter((o) => o.result === 'STALE')).toHaveLength(stale.length);
        expect(outcomes.filter((o) => o.result === 'DUPLICATE')).toHaveLength(
          order.length - expected.size,
        );
        for (const o of outcomes.filter((outcome) => outcome.result === 'STALE')) {
          expect(o.revision).toBeLessThanOrEqual(o.lastRevision!);
        }
        expect(regressions).toEqual([]);
      }),
      RUNS,
    );
  });

  it('converge when deliveries of one run overlap', async () => {
    await checkProperty(
      fc.asyncProperty(
        arrivals,
        fc.integer({ min: 2, max: 4 }),
        async ({ runs, order }, parallel) => {
          const w = await writeRuns(runs);
          await inBatches(order, parallel, (arrival) => deliver(w, arrival));

          await expectInOrderState(w);
          const ledger = await ledgerFor(w);
          expect(ledger.size).toBe(runs * REVISIONS.length);
          const statuses = new Set([...ledger.values()].map((row) => row.status));
          expect([...statuses].every((s) => s === 'PROCESSED' || s === 'IGNORED_STALE')).toBe(true);
          for (const run of w.eventIds) {
            expect(ledger.get(run[4]!)?.status).toBe('PROCESSED');
          }
          // The handler ran once per processed event and never saw the projection move back.
          const processed = [...ledger.values()].filter((row) => row.status === 'PROCESSED');
          const applied = await tdb.postgres.sql<{ applied: number }>(
            'SELECT coalesce(sum(applied), 0)::int AS applied FROM public.it_delivery_projection WHERE tenant_id = $1',
            [w.tenantId],
          );
          expect(applied[0]?.applied).toBe(processed.length);
          expect(regressions).toEqual([]);
        },
      ),
      Math.max(1, Math.floor(RUNS / 2)),
    );
  });

  it('record each run as its own ordering key', async () => {
    const w = await writeRuns(2);
    await deliver(w, { run: 0, revision: 4 });
    await deliver(w, { run: 1, revision: 2 });
    await deliver(w, { run: 1, revision: 1 });
    await deliver(w, { run: 0, revision: 5 });
    const ledger = await ledgerOf(tdb, w.tenantId);
    expect(
      ledger.map((row) => [row.ordering_key, row.ordering_revision, row.status]).sort(),
    ).toEqual(
      [
        [`execution:${w.runIds[0]!}`, '4', 'PROCESSED'],
        [`execution:${w.runIds[0]!}`, '5', 'PROCESSED'],
        [`execution:${w.runIds[1]!}`, '1', 'IGNORED_STALE'],
        [`execution:${w.runIds[1]!}`, '2', 'PROCESSED'],
      ].sort(),
    );
  });

  it('ignore a second event at a revision already processed (S02-DR-083: ≤)', async () => {
    const w = await writeRuns(1);
    const runId = w.runIds[0]!;
    const [again] = await writeEvents(tdb, w.tenantId, [stateChanged(runId, 3)]);
    await deliver(w, { run: 0, revision: 3 });
    await h.deliver(w.tenantId, { eventId: again!, consumerKey: 'run-state' });
    expect((await ledgerFor(w)).get(again!)).toMatchObject({
      status: 'IGNORED_STALE',
      ordering_revision: '3',
    });
    expect(
      h.outcomes.find((o) => o.eventId === again && o.consumerKey === 'run-state'),
    ).toMatchObject({ result: 'STALE', revision: 3, lastRevision: 3 });
  });

  it('leave consumers without ordering to handle every event as it arrives', async () => {
    const w = await writeRuns(1);
    for (const revision of [5, 2, 4]) await deliver(w, { run: 0, revision }, 'run-feed');
    const ledger = [...(await ledgerFor(w, 'run-feed')).values()];
    expect(ledger.map((row) => [row.status, row.ordering_key, row.ordering_revision])).toEqual([
      ['PROCESSED', null, null],
      ['PROCESSED', null, null],
      ['PROCESSED', null, null],
    ]);
    expect(await projectionOf(tdb, w.tenantId)).toEqual([
      { aggregate_id: `feed:${w.runIds[0]!}`, revision: '4', state: 'S4' },
    ]);
  });
});
