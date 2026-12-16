import type { PrefixedId, TenantId } from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { txClient } from '../../src/db/tx.js';
import type { Database } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { DeadLetterStore } from '../../src/jobs/dead-letter.js';
import { defineTask } from '../../src/jobs/define-task.js';
import type { KernelJobScheduler } from '../../src/jobs/scheduler.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../src/outbox/publisher.js';
import { SubscriptionRegistry } from '../../src/outbox/subscriptions.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  NOW,
  PROCEDURE_SQL,
  procedureRepository,
  procedureRows,
  seedProcedure,
} from './fixtures/command-bus.js';
import {
  DELIVERY_SQL,
  auditWriter,
  deliveryHarness,
  started,
  writeEvents,
} from './fixtures/delivery.js';
import { clock, ids, jobDatabase, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/**
 * T02-039: a job or event is processed in its own tenant's transaction only (S02-AC-022,
 * NFR-SEC-001), through the real runner, publisher and dead-letter store. The `__pos` tenant binds
 * the job's transactions (RLS sees and accepts that tenant's rows only), so a payload naming
 * another tenant's aggregate finds nothing, writes nothing and is dead-lettered in the job's own
 * tenant at once, never retried into success. Deliveries of another tenant's event are refused the
 * same way (`delivery.test.ts`, "an event of another tenant").
 */
const PROBE_TASK = 'scope.probe';
const MODES = ['read', 'repository', 'blindUpdate', 'insertForeign', 'scheduleForeign'] as const;
const Probe = z.strictObject({
  label: z.string().max(64),
  mode: z.enum(MODES),
  procedureId: z.string().max(64).optional(),
  /** The other tenant the probe writes or schedules for. */
  foreignTenant: z.string().max(64).optional(),
});
type Probe = z.output<typeof Probe>;

/** What a handler saw in its transaction. */
type Seen = {
  readonly label: string;
  /** `app.tenant_id` of the transaction. */
  readonly bound: string;
  /** Tenants of every procedure row the transaction can read. */
  readonly visible: readonly string[];
  readonly updated?: number;
};

const seen: Seen[] = [];
const runs = new Map<string, number>();
const procedures = procedureRepository();
const store = new DeadLetterStore({ ids, clock });
let scheduler: KernelJobScheduler;

async function observe(tx: Parameters<typeof txClient>[0], label: string, extra: object = {}) {
  const client = txClient(tx);
  const bound = await client.query<{ t: string }>(
    "SELECT current_setting('app.tenant_id', true) AS t",
  );
  const visible = await client.query<{ tenant_id: string }>(
    'SELECT DISTINCT tenant_id FROM public.it_bus_procedures ORDER BY 1',
  );
  seen.push({
    label,
    bound: bound.rows[0]?.t ?? '',
    visible: visible.rows.map((row) => row.tenant_id),
    ...extra,
  });
}

const probeTask = defineTask({
  key: PROBE_TASK,
  payload: Probe,
  scope: 'TENANT',
  maxAttempts: 3,
  backoff: { baseMs: 1_000, capMs: 1_000 },
  handler: (ctx, p) =>
    ctx.withTenantTx(async (tx) => {
      runs.set(p.label, (runs.get(p.label) ?? 0) + 1);
      const client = txClient(tx);
      switch (p.mode) {
        case 'read':
          await observe(tx, p.label);
          return;
        case 'repository': {
          // What a module does: load the aggregate the payload names through its repository.
          const row = await procedures.findById(tx, p.procedureId ?? '');
          await observe(tx, p.label);
          if (row === null) {
            throw new KernelInvariantError('scope.aggregate_missing', 'the job names no aggregate');
          }
          await client.query('UPDATE public.it_bus_procedures SET title = $2 WHERE id = $1', [
            row.id,
            'Touched',
          ]);
          return;
        }
        case 'blindUpdate': {
          // A careless module: no tenant predicate at all. RLS still holds it to its tenant.
          const result = await client.query(
            'UPDATE public.it_bus_procedures SET title = $2 WHERE id = $1',
            [p.procedureId, 'Hijacked'],
          );
          await observe(tx, p.label, { updated: result.rowCount ?? 0 });
          return;
        }
        case 'insertForeign':
          await observe(tx, p.label);
          await client.query(
            `INSERT INTO public.it_bus_procedures (id, tenant_id, state, title, updated_at)
             VALUES ($1, $2, 'DRAFT', 'Planted', $3)`,
            [ids.next('prc'), p.foreignTenant, NOW],
          );
          return;
        case 'scheduleForeign':
          await observe(tx, p.label);
          await scheduler.schedule(tx, {
            task: PROBE_TASK,
            tenantId: p.foreignTenant as TenantId,
            payload: { label: `${p.label}-planted`, mode: 'read' },
            jobKey: `${p.label}-planted`,
          });
      }
    }),
});

const deliveries: Seen[] = [];
const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: 'scope-board',
      eventTypes: ['ExecutionStarted'],
      ordering: 'NONE',
      async handler(ctx, event) {
        const client = txClient(ctx.tx);
        const bound = await client.query<{ t: string }>(
          "SELECT current_setting('app.tenant_id', true) AS t",
        );
        const visible = await client.query<{ tenant_id: string }>(
          'SELECT DISTINCT tenant_id FROM public.it_bus_procedures ORDER BY 1',
        );
        deliveries.push({
          label: event.eventId,
          bound: bound.rows[0]?.t ?? '',
          visible: visible.rows.map((row) => row.tenant_id),
        });
      },
    }),
  )
  .seal();

let tdb: TestDatabase;
let workerDb: Database;
let jobs: JobHarness;
let publisher: OutboxPublisher;
const mine = ids.next('tnt');
const theirs = ids.next('tnt');
let myProcedure: PrefixedId<'prc'>;
let theirProcedure: PrefixedId<'prc'>;

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL, DELIVERY_SQL] });
  const h = deliveryHarness(tdb.db, consumers, {}, [probeTask]);
  scheduler = h.scheduler;
  workerDb = jobDatabase(tdb.postgres);
  jobs = await startRunner(tdb.postgres, workerDb, h.tasks, { scheduler, deadLetters: store });
  const subscriptions = new SubscriptionRegistry();
  for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
  publisher = new OutboxPublisher({
    db: workerDb,
    scheduler,
    subscriptions: subscriptions.seal(),
    audit: auditWriter(),
    deadLetters: store,
    clock,
  });
  myProcedure = await seedProcedure(tdb, mine);
  theirProcedure = await seedProcedure(tdb, theirs);
});

afterAll(async () => {
  await jobs.runner.stop();
  await workerDb.end();
  await tdb.stop();
});

/** Schedules a probe for `tenantId` as a request of that tenant would. */
const probe = (tenantId: TenantId, payload: Probe) =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, (tx) =>
    scheduler.schedule(tx, { task: PROBE_TASK, tenantId, payload, jobKey: payload.label }),
  );

/** The last outcome of the probe `label` once it is final (not a retry). */
const settled = (label: string) =>
  waitFor(
    () =>
      jobs.log
        .of(label)
        .find((result) => result.outcome === 'SUCCEEDED' || result.outcome === 'DEAD_LETTERED'),
    20_000,
    `${label} to settle`,
  );

const itemsOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{
    job_key: string;
    source_kind: string;
    attempts: number;
    last_error_class: string;
    last_error_code: string;
  }>(
    `SELECT job_key, source_kind, attempts, last_error_class, last_error_code
       FROM kernel.dead_letter_items WHERE tenant_id = $1 ORDER BY created_at`,
    [tenantId],
  );

const auditOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{ kind: string; action: string }>(
    'SELECT kind, action FROM kernel.audit_events WHERE tenant_id = $1 ORDER BY seq',
    [tenantId],
  );

const titlesOf = async (tenantId: TenantId) =>
  (await procedureRows(tdb, tenantId)).map((row) => [row.id, row.title, row.revision]);

describe('a job’s transaction (S02-AC-022)', () => {
  it('is bound to the job’s tenant and sees only its rows', async () => {
    await probe(mine, { label: 'scope-read', mode: 'read' });
    expect(await settled('scope-read')).toMatchObject({ outcome: 'SUCCEEDED', tenantId: mine });
    expect(seen.find((s) => s.label === 'scope-read')).toEqual({
      label: 'scope-read',
      bound: mine,
      visible: [mine],
    });
  });

  it('fails closed when the payload names another tenant’s aggregate', async () => {
    const before = await titlesOf(theirs);
    await probe(mine, { label: 'scope-repo', mode: 'repository', procedureId: theirProcedure });

    expect(await settled('scope-repo')).toMatchObject({
      outcome: 'DEAD_LETTERED',
      attempt: 1,
      errorClass: 'PERMANENT',
    });
    // Not retried: a missing row under RLS does not heal (S02 design §5.8).
    expect(runs.get('scope-repo')).toBe(1);
    expect(await itemsOf(mine)).toContainEqual({
      job_key: 'scope-repo',
      source_kind: 'JOB',
      attempts: 1,
      last_error_class: 'PERMANENT',
      last_error_code: 'INTERNAL_ERROR',
    });
    expect(await titlesOf(theirs)).toEqual(before);
    expect(await itemsOf(theirs)).toEqual([]);
    expect(await auditOf(theirs)).toEqual([]);
  });

  it('with its own tenant’s aggregate the same job succeeds', async () => {
    await probe(mine, { label: 'scope-own', mode: 'repository', procedureId: myProcedure });
    expect(await settled('scope-own')).toMatchObject({ outcome: 'SUCCEEDED' });
    expect((await titlesOf(mine)).find(([id]) => id === myProcedure)?.[1]).toBe('Touched');
  });

  it('cannot change another tenant’s row even without a tenant predicate', async () => {
    const before = await titlesOf(theirs);
    await probe(mine, { label: 'scope-blind', mode: 'blindUpdate', procedureId: theirProcedure });
    expect(await settled('scope-blind')).toMatchObject({ outcome: 'SUCCEEDED' });
    expect(seen.find((s) => s.label === 'scope-blind')).toMatchObject({ bound: mine, updated: 0 });
    expect(await titlesOf(theirs)).toEqual(before);
  });

  it('refuses a row written for another tenant and dead-letters the job at once', async () => {
    const before = await titlesOf(theirs);
    await probe(mine, { label: 'scope-insert', mode: 'insertForeign', foreignTenant: theirs });

    expect(await settled('scope-insert')).toMatchObject({
      outcome: 'DEAD_LETTERED',
      attempt: 1,
      errorClass: 'PERMANENT',
    });
    expect(runs.get('scope-insert')).toBe(1);
    expect(jobs.log.invariants).toContain('pg.rls_violation');
    expect(await titlesOf(theirs)).toEqual(before);
    expect(await itemsOf(theirs)).toEqual([]);
  });

  it('cannot schedule work for another tenant', async () => {
    await probe(mine, { label: 'scope-sched', mode: 'scheduleForeign', foreignTenant: theirs });

    expect(await settled('scope-sched')).toMatchObject({
      outcome: 'DEAD_LETTERED',
      attempt: 1,
      errorClass: 'PERMANENT',
    });
    const planted = await tdb.postgres.sql(
      'SELECT key FROM graphile_worker._private_jobs WHERE key LIKE $1',
      ['%scope-sched-planted'],
    );
    expect(planted).toEqual([]);
    expect(jobs.log.of('scope-sched-planted')).toEqual([]);
  });
});

describe('an event’s delivery (S02-AC-022)', () => {
  it('runs in the event’s tenant transaction and sees only its rows', async () => {
    const [eventId] = await writeEvents(tdb, theirs, [started()]);
    const batch = await publisher.publishOnce();
    expect(batch.published.map((event) => event.eventId)).toContain(eventId);

    const delivered = await waitFor(
      () => deliveries.find((d) => d.label === eventId),
      20_000,
      `the delivery of ${String(eventId)}`,
    );
    expect(delivered).toEqual({ label: eventId, bound: theirs, visible: [theirs] });
  });
});
