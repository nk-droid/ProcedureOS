import type {
  DomainEvent,
  OutboxEventInput,
  PrefixedId,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Database } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { defineTask } from '../../src/jobs/define-task.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import type {
  DeliveryContext,
  DeliveryDeadLetterPayload,
  DeliveryTaskPayload,
} from '../../src/outbox/delivery.js';
import { deliveryJob } from '../../src/outbox/subscriptions.js';
import type { CommandOutcome } from '../../src/pipeline/command-bus.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { DomainRejection } from '../../src/pipeline/domain-rejection.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  commandBus,
  idempotencyRows,
  jobRows,
  procedureRepository,
  procedureRows,
} from './fixtures/command-bus.js';
import {
  DELIVERY_SQL,
  NOW,
  applyEffect,
  deliveryHarness,
  effectsOf,
  ledgerOf,
  producer,
  started,
  writeEvents,
} from './fixtures/delivery.js';
import type { DeliveryHarness } from './fixtures/delivery.js';
import { ids, jobDatabase, sleep, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/**
 * T02-032: deliveries that cannot or must not reach their consumer are dead-lettered with what a
 * replay needs (S02 design §5.8, S02-AC-022), and a consumer's effects commit with its delivery.
 */
let tdb: TestDatabase;
let h: DeliveryHarness;
let jobs: JobHarness;
const databases: Database[] = [];

type EventId = PrefixedId<'obx'>;
type Script = (ctx: DeliveryContext, event: DomainEvent) => Promise<void>;

/** `<consumerKey>:<eventId>` of every handler run. */
const handled: string[] = [];
/** Runs whose `run-alerts` delivery fails. */
const failing = new Set<string>();
/** What `task-relay` does with an event, by event ID. */
const scripts = new Map<string, Script>();

const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: 'run-board',
      eventTypes: ['ExecutionStarted'],
      ordering: 'NONE',
      handler: async (ctx, event) => {
        handled.push(`run-board:${event.eventId}`);
        await applyEffect(ctx.tx, ctx.trusted.tenantId, ctx.consumerKey, event.eventId);
      },
    }),
  )
  .register(
    subscribe({
      consumerKey: 'run-alerts',
      eventTypes: ['ExecutionStarted'],
      ordering: 'NONE',
      maxAttempts: 1,
      handler: async (ctx, event) => {
        handled.push(`run-alerts:${event.eventId}`);
        const { runId } = event.data as { runId: string };
        if (failing.has(runId)) throw new Error('alert rule broken');
        await applyEffect(ctx.tx, ctx.trusted.tenantId, ctx.consumerKey, event.eventId);
      },
    }),
  )
  .register(
    subscribe({
      consumerKey: 'task-relay',
      eventTypes: ['TaskAssigned'],
      ordering: 'NONE',
      handler: async (ctx, event) => {
        handled.push(`task-relay:${event.eventId}`);
        await scripts.get(event.eventId)?.(ctx, event);
      },
    }),
  )
  .seal();

/** Runs of the task consumers schedule, as the runner ran them. */
const reindexed: { runId: string; correlationId: string; causationId: string | null }[] = [];
const reindex = defineTask({
  key: 'runs.reindex',
  payload: z.strictObject({ runId: z.string().max(64) }),
  scope: 'TENANT',
  handler: (ctx, payload) => {
    reindexed.push({
      runId: payload.runId,
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
    });
    return Promise.resolve();
  },
});

const procedures = procedureRepository();

/** Commands a delivery dispatches, as the job's `SYSTEM_JOB` principal. */
const recordAssignment = defineCommand({
  name: 'recordAssignment',
  payload: z.strictObject({ title: z.string().max(200) }),
  result: z.strictObject({ procedureId: z.string() }),
  permission: 'procedure.author',
  allowedPrincipals: ['SYSTEM_JOB'],
  async handler(ctx, payload) {
    const id = ctx.ids.next('prc');
    await procedures.insert(ctx.tx, { id, state: 'DRAFT', title: payload.title });
    ctx.transition({
      aggregate: { type: 'procedure', id },
      before: null,
      after: { state: 'DRAFT', revision: 1 },
    });
    return { result: { procedureId: id }, revisions: { [`procedure:${id}`]: 1 } };
  },
});

const refuseAssignment = defineCommand({
  name: 'refuseAssignment',
  payload: z.strictObject({ title: z.string().max(200) }),
  result: z.null(),
  permission: 'procedure.author',
  allowedPrincipals: ['SYSTEM_JOB'],
  async handler(ctx, payload) {
    await procedures.insert(ctx.tx, {
      id: ctx.ids.next('prc'),
      state: 'DRAFT',
      title: payload.title,
    });
    throw new DomainRejection('PRECONDITION_FAILED', { reason: 'NOT_ALLOWED_NOW' });
  },
});

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [DELIVERY_SQL, PROCEDURE_SQL] });
  const bus = commandBus(
    tdb,
    new CommandRegistry().register(recordAssignment).register(refuseAssignment).seal(),
  );
  h = deliveryHarness(tdb.db, consumers, { commands: bus.bus }, [reindex]);
  const runnerDb = jobDatabase(tdb.postgres);
  databases.push(runnerDb);
  jobs = await startRunner(tdb.postgres, runnerDb, h.tasks, { scheduler: h.scheduler });
});

afterAll(async () => {
  await jobs.runner.stop();
  await Promise.all(databases.map((db) => db.end()));
  await tdb.stop();
});

const assigned = (): OutboxEventInput => ({
  eventType: 'TaskAssigned',
  schemaVersion: 1,
  aggregate: { type: 'assignment', id: ids.next('asg'), revision: 1 },
  data: { assignmentId: ids.next('asg') },
  occurredAt: NOW,
});

/** Schedules the delivery job of `eventId` to `consumerKey` for `tenantId`, as the publisher would. */
async function enqueue(
  tenantId: TenantId,
  consumerKey: string,
  eventId: EventId,
  envelope?: unknown,
): Promise<string> {
  const subscription = consumers.get(consumerKey)!.subscription;
  const job = deliveryJob(subscription, { eventId, tenantId, partitionKey: eventId });
  await tdb.db.withTenantTx(producer(tenantId), {}, (tx) =>
    h.scheduler.schedule(
      tx,
      envelope === undefined ? job : { ...job, payload: { ...job.payload, envelope } },
    ),
  );
  return job.jobKey!;
}

const deadLettered = (jobKey: string) =>
  waitFor(
    () => jobs.deadLetters.items.find((item) => item.jobKey === jobKey),
    15_000,
    `dead letter of ${jobKey}`,
  );

const outcomeOf = (consumerKey: string, eventId: EventId) =>
  waitFor(
    () => h.outcomes.find((o) => o.consumerKey === consumerKey && o.eventId === eventId),
    15_000,
    `delivery of ${eventId}`,
  );

/** The stored envelope, as a replay would carry it. */
const envelopeOf = async (eventId: EventId) =>
  (
    await tdb.postgres.sql<{ envelope: DeliveryTaskPayload['envelope'] }>(
      'SELECT envelope FROM kernel.outbox_events WHERE id = $1',
      [eventId],
    )
  )[0]?.envelope;

const purge = (eventId: EventId) =>
  tdb.postgres.sql('DELETE FROM kernel.outbox_events WHERE id = $1', [eventId], 'pos_kernel');

const auditOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{
    kind: string;
    action: string;
    result: string;
    principal_type: string;
    principal_ref: string;
    correlation_id: string;
    causation_id: string | null;
  }>(
    `SELECT kind, action, result, principal_type, principal_ref, correlation_id, causation_id
       FROM kernel.audit_events WHERE tenant_id = $1 ORDER BY seq`,
    [tenantId],
  );

const emittedOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{ event_type: string; correlation_id: string; causation_id: string | null }>(
    `SELECT event_type, correlation_id, causation_id FROM kernel.outbox_events
      WHERE tenant_id = $1 AND event_type = 'ExecutionStateChanged' ORDER BY seq`,
    [tenantId],
  );

describe('an event of another tenant (S02-AC-022)', () => {
  it('is dead-lettered as a security invariant without reaching the consumer', async () => {
    const mine = ids.next('tnt');
    const theirs = ids.next('tnt');
    const [eventId] = (await writeEvents(tdb, theirs, [started()])) as [EventId];

    const jobKey = await enqueue(mine, 'run-board', eventId);

    expect(await deadLettered(jobKey)).toMatchObject({
      sourceKind: 'EVENT_DELIVERY',
      task: 'pos.event.deliver',
      tenantId: mine,
      consumerKey: 'run-board',
      outboxEventId: eventId,
      attempts: 1,
      lastErrorClass: 'PERMANENT',
      lastErrorCode: 'INTERNAL_ERROR',
      // The other tenant's event stays out of this tenant's dead-letter item.
      payload: { job: { eventId, consumerKey: 'run-board' }, envelope: null },
    });
    expect(h.invariants).toContainEqual({ invariant: 'delivery.tenant_mismatch', security: true });
    expect(await outcomeOf('run-board', eventId)).toMatchObject({
      tenantId: mine,
      result: 'FAILED',
      errorName: 'KernelInvariantError',
    });
    expect(handled).not.toContain(`run-board:${eventId}`);
    expect(await ledgerOf(tdb, mine)).toEqual([]);
    expect(await ledgerOf(tdb, theirs)).toEqual([]);
    expect(await effectsOf(tdb, mine)).toEqual([]);
    expect((await auditOf(mine)).map((row) => [row.kind, row.action, row.result])).toEqual([
      ['SYSTEM', 'kernel.event.deadLettered', 'ERROR'],
    ]);
    expect(await auditOf(theirs)).toEqual([]);
  });

  it('is refused when a replay carries another tenant’s copy', async () => {
    const mine = ids.next('tnt');
    const [eventId] = (await writeEvents(tdb, ids.next('tnt'), [started()])) as [EventId];
    const envelope = await envelopeOf(eventId);
    const before = h.invariants.length;

    await expect(
      h.deliver(mine, {
        eventId,
        consumerKey: 'run-board',
        ...(envelope === undefined ? {} : { envelope }),
      }),
    ).rejects.toBeInstanceOf(KernelInvariantError);
    expect(h.invariants.slice(before)).toEqual([
      { invariant: 'delivery.tenant_mismatch', security: true },
    ]);
    expect(handled).not.toContain(`run-board:${eventId}`);
    expect(await ledgerOf(tdb, mine)).toEqual([]);
  });
});

describe('an event purged before delivery', () => {
  it('is dead-lettered as EVENT_PURGED when the job carries no copy', async () => {
    const tenantId = ids.next('tnt');
    const [eventId] = (await writeEvents(tdb, tenantId, [started()])) as [EventId];
    await purge(eventId);
    const before = h.invariants.length;

    const jobKey = await enqueue(tenantId, 'run-board', eventId);

    expect(await deadLettered(jobKey)).toMatchObject({
      sourceKind: 'EVENT_DELIVERY',
      tenantId,
      consumerKey: 'run-board',
      outboxEventId: eventId,
      attempts: 1,
      lastErrorClass: 'PERMANENT',
      lastErrorCode: 'PERMANENT:EVENT_PURGED',
      payload: { job: { eventId, consumerKey: 'run-board' }, envelope: null },
    });
    expect(h.invariants.slice(before)).toEqual([]);
    expect(handled).not.toContain(`run-board:${eventId}`);
    expect(await ledgerOf(tdb, tenantId)).toEqual([]);
  });

  it('is delivered from the copy the job carries', async () => {
    const tenantId = ids.next('tnt');
    const [eventId] = (await writeEvents(tdb, tenantId, [started()])) as [EventId];
    const envelope = await envelopeOf(eventId);
    await purge(eventId);

    await enqueue(tenantId, 'run-board', eventId, envelope);

    expect(await outcomeOf('run-board', eventId)).toMatchObject({ result: 'PROCESSED' });
    expect(await effectsOf(tdb, tenantId)).toEqual([
      { consumer_key: 'run-board', event_id: eventId, applied: 1 },
    ]);
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([
      { consumer_key: 'run-board', dedupe_key: eventId, status: 'PROCESSED' },
    ]);
  });
});

describe('a delivery that runs out of attempts', () => {
  it('dead-letters a copy of the event that replays once the outbox row is gone', async () => {
    const tenantId = ids.next('tnt');
    const runId = ids.next('run');
    failing.add(runId);
    const [eventId] = (await writeEvents(tdb, tenantId, [started(runId)])) as [EventId];

    const jobKey = await enqueue(tenantId, 'run-alerts', eventId);
    const item = await deadLettered(jobKey);

    expect(item).toMatchObject({
      sourceKind: 'EVENT_DELIVERY',
      consumerKey: 'run-alerts',
      outboxEventId: eventId,
      attempts: 1,
      lastErrorClass: 'TRANSIENT',
      payload: {
        job: { eventId, consumerKey: 'run-alerts' },
        envelope: { eventId, eventType: 'ExecutionStarted', tenantId, data: { runId } },
      },
    });
    // The failed attempt's ledger row rolled back with it.
    expect(await ledgerOf(tdb, tenantId)).toEqual([]);
    expect((await auditOf(tenantId)).map((row) => row.action)).toEqual([
      'kernel.event.deadLettered',
    ]);

    // The fix ships, the row is purged, and the item is replayed with its copy.
    failing.delete(runId);
    await purge(eventId);
    const { job, envelope } = item.payload as DeliveryDeadLetterPayload;
    const replay = {
      ...job,
      ...(envelope === null ? {} : { envelope: envelope as DeliveryTaskPayload['envelope'] }),
    };
    await h.deliver(tenantId, replay);
    await h.deliver(tenantId, replay);

    expect(await effectsOf(tdb, tenantId)).toEqual([
      { consumer_key: 'run-alerts', event_id: eventId, applied: 1 },
    ]);
    expect(
      h.outcomes
        .filter((o) => o.consumerKey === 'run-alerts' && o.eventId === eventId)
        .map((o) => o.result),
    ).toEqual(['FAILED', 'PROCESSED', 'DUPLICATE']);
  });
});

describe('the delivery context (S02 design §4.2)', () => {
  const relay = async (script: Script) => {
    const tenantId = ids.next('tnt');
    const origin: TrustedContext = producer(tenantId);
    const [eventId] = (await writeEvents(tdb, tenantId, [assigned()], origin)) as [EventId];
    scripts.set(eventId, script);
    const deliver = (attempt = 1) =>
      h.deliver(
        tenantId,
        { eventId, consumerKey: 'task-relay' },
        { attempt, correlationId: origin.correlationId },
      );
    return { tenantId, eventId, origin, deliver };
  };

  it('writes what the consumer emits, schedules and audits with the delivery', async () => {
    const runId = ids.next('run');
    const { tenantId, eventId, origin, deliver } = await relay((ctx) => {
      ctx.emit({
        eventType: 'ExecutionStateChanged',
        schemaVersion: 1,
        aggregate: { type: 'execution', id: runId, revision: 2 },
        data: { runId, state: 'ASSIGNED' },
      });
      ctx.schedule({ task: 'runs.reindex', payload: { runId } });
      ctx.audit({ kind: 'SYSTEM', action: 'runs.assignmentRelayed' });
      return Promise.resolve();
    });

    await deliver();
    await deliver(2);

    // Effects carry the producer's correlation and the event as their cause.
    expect(await emittedOf(tenantId)).toEqual([
      {
        event_type: 'ExecutionStateChanged',
        correlation_id: origin.correlationId,
        causation_id: eventId,
      },
    ]);
    expect(
      await waitFor(() => reindexed.find((run) => run.runId === runId), 15_000, 'the reindex'),
    ).toEqual({ runId, correlationId: origin.correlationId, causationId: eventId });
    expect(await auditOf(tenantId)).toEqual([
      {
        kind: 'SYSTEM',
        action: 'runs.assignmentRelayed',
        result: 'SUCCEEDED',
        principal_type: 'SYSTEM_JOB',
        principal_ref: `SYSTEM_JOB:evt:task-relay:${eventId}`,
        correlation_id: origin.correlationId,
        causation_id: eventId,
      },
    ]);
    // The second delivery was a duplicate: nothing ran or was written again.
    expect(handled.filter((entry) => entry === `task-relay:${eventId}`)).toHaveLength(1);
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([
      { consumer_key: 'task-relay', status: 'PROCESSED', delivery_count: 2 },
    ]);
  });

  it('writes nothing the consumer collected when it throws', async () => {
    const runId = ids.next('run');
    const { tenantId, origin, deliver } = await relay((ctx) => {
      ctx.emit({
        eventType: 'ExecutionStateChanged',
        schemaVersion: 1,
        aggregate: { type: 'execution', id: runId, revision: 2 },
        data: { runId, state: 'ASSIGNED' },
      });
      ctx.schedule({ task: 'runs.reindex', payload: { runId } });
      ctx.audit({ kind: 'SYSTEM', action: 'runs.assignmentRelayed' });
      return Promise.reject(new Error('relay failed'));
    });

    await expect(deliver()).rejects.toThrow('relay failed');

    expect(await emittedOf(tenantId)).toEqual([]);
    expect(await jobRows(tdb, origin.correlationId)).toEqual([]);
    // A job that had been committed would have run by now.
    await sleep(300);
    expect(reindexed.filter((run) => run.runId === runId)).toEqual([]);
    expect(await auditOf(tenantId)).toEqual([]);
    expect(await ledgerOf(tdb, tenantId)).toEqual([]);
  });

  it('commits dispatched commands with the delivery, keyed by consumer, event and ordinal', async () => {
    const outcomes: CommandOutcome[] = [];
    const { tenantId, eventId, deliver } = await relay(async (ctx) => {
      outcomes.push(await ctx.dispatch({ command: 'recordAssignment', payload: { title: 'A' } }));
      outcomes.push(await ctx.dispatch({ command: 'recordAssignment', payload: { title: 'B' } }));
    });

    await deliver();
    await deliver(2);

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true]);
    expect((await procedureRows(tdb, tenantId)).map((row) => row.title).sort()).toEqual(['A', 'B']);
    expect(await idempotencyRows(tdb, `evt:task-relay:${eventId}:1`)).toHaveLength(1);
    expect(await idempotencyRows(tdb, `evt:task-relay:${eventId}:2`)).toHaveLength(1);
    const commands = (await auditOf(tenantId)).filter((row) => row.kind === 'COMMAND');
    expect(commands.map((row) => [row.action, row.principal_type])).toEqual([
      ['recordAssignment', 'SYSTEM_JOB'],
      ['recordAssignment', 'SYSTEM_JOB'],
    ]);
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([
      { status: 'PROCESSED', delivery_count: 2 },
    ]);
  });

  it('returns a rejected command and still commits the delivery', async () => {
    const outcomes: CommandOutcome[] = [];
    const { tenantId, deliver } = await relay(async (ctx) => {
      outcomes.push(await ctx.dispatch({ command: 'refuseAssignment', payload: { title: 'R' } }));
    });

    await deliver();

    const [refused] = outcomes;
    expect(refused?.ok === false && [refused.rejection.stage, refused.rejection.code]).toEqual([
      'S12',
      'PRECONDITION_FAILED',
    ]);
    // The command's write rolled back to its savepoint; its rejection is recorded.
    expect(await procedureRows(tdb, tenantId)).toEqual([]);
    expect(
      (await auditOf(tenantId)).map((row) => [row.kind, row.action, row.principal_type]),
    ).toEqual([['REJECTION', 'refuseAssignment', 'SYSTEM_JOB']]);
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([{ status: 'PROCESSED' }]);
  });

  it('undoes dispatched commands when the consumer throws afterwards, and redoes them on retry', async () => {
    let fail = true;
    const { tenantId, eventId, deliver } = await relay(async (ctx) => {
      await ctx.dispatch({ command: 'recordAssignment', payload: { title: 'Once' } });
      if (fail) throw new Error('relay failed after dispatch');
    });

    await expect(deliver()).rejects.toThrow('relay failed after dispatch');
    expect(await procedureRows(tdb, tenantId)).toEqual([]);
    expect(await idempotencyRows(tdb, `evt:task-relay:${eventId}:1`)).toEqual([]);
    expect(await auditOf(tenantId)).toEqual([]);
    expect(await ledgerOf(tdb, tenantId)).toEqual([]);

    fail = false;
    await deliver(2);
    expect((await procedureRows(tdb, tenantId)).map((row) => row.title)).toEqual(['Once']);
    expect(await idempotencyRows(tdb, `evt:task-relay:${eventId}:1`)).toHaveLength(1);
    expect(await ledgerOf(tdb, tenantId)).toMatchObject([{ status: 'PROCESSED' }]);
  });

  it('refuses to dispatch without a command bus', async () => {
    const bare = deliveryHarness(tdb.db, consumers, {}, [reindex]);
    const tenantId = ids.next('tnt');
    const [eventId] = (await writeEvents(tdb, tenantId, [assigned()])) as [EventId];
    scripts.set(eventId, async (ctx) => {
      await ctx.dispatch({ command: 'recordAssignment', payload: { title: 'Nowhere' } });
    });

    await expect(bare.deliver(tenantId, { eventId, consumerKey: 'task-relay' })).rejects.toThrow(
      KernelInvariantError,
    );
    expect(bare.invariants).toEqual([{ invariant: 'delivery.no_command_bus', security: false }]);
    expect(await ledgerOf(tdb, tenantId)).toEqual([]);
  });
});
