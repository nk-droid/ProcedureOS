import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import type { Database } from '../../src/db/tx.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../src/outbox/publisher.js';
import type { OutboxDeadLetterSink } from '../../src/outbox/publisher.js';
import { SubscriptionRegistry } from '../../src/outbox/subscriptions.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { startTracing } from '../../src/telemetry/tracing.js';
import type { Tracing } from '../../src/telemetry/tracing.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  TASKS,
  commandBus,
  envelope,
  jobRows,
  procedureRepository,
  userContext,
} from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';
import {
  DELIVERY_SQL,
  applyEffect,
  deliveryHarness,
  started,
  writeEvents,
} from './fixtures/delivery.js';
import type { DeliveryHarness } from './fixtures/delivery.js';
import { clock, ids, jobDatabase, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/**
 * T02-041: kernel spans over a real database (S02 design §8.3). A command's job attempt and a
 * published event's delivery start traces of their own, linked to the span that scheduled them
 * through `__pos.traceparent`; no span carries the tenant or a statement value.
 */
const exporter = new InMemorySpanExporter();
let tracing: Tracing;
let tdb: TestDatabase;
let bus: BusHarness;
let delivery: DeliveryHarness;
let jobs: JobHarness;
let workerDb: Database;
let publisher: OutboxPublisher;

const procedures = procedureRepository();
const createProcedure = defineCommand({
  name: 'createProcedure',
  payload: z.strictObject({ title: z.string().min(1).max(200) }),
  result: z.strictObject({ procedureId: z.string() }),
  permission: 'procedure.author',
  async handler(ctx, payload) {
    const id = ctx.ids.next('prc');
    await procedures.insert(ctx.tx, { id, state: 'DRAFT', title: payload.title });
    ctx.transition({
      aggregate: { type: 'procedure', id },
      before: null,
      after: { state: 'DRAFT', revision: 1 },
    });
    ctx.schedule({
      task: 'procedures.index',
      payload: { procedureId: id },
      ...(payload.title === LATER ? { runAt: '2099-01-01T00:00:00.000Z' as Instant } : {}),
    });
    return { result: { procedureId: id }, revisions: { [`procedure:${id}`]: 1 } };
  },
});
/** The title of a procedure whose job is due long after the suite, so its row can be read. */
const LATER = 'Index later';

const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: 'run-board',
      eventTypes: ['ExecutionStarted'],
      ordering: 'NONE',
      handler: (ctx, event) =>
        applyEffect(ctx.tx, ctx.trusted.tenantId, ctx.consumerKey, event.eventId),
    }),
  )
  .seal();

const deadLetters: OutboxDeadLetterSink = {
  deadLetterEvent: () => Promise.reject(new Error('no fan-out fails here')),
  resolvePublished: (_tx: Tx) => Promise.resolve([]),
};

beforeAll(async () => {
  tracing = await startTracing({
    serviceName: 'pos-kernel-it',
    role: 'test',
    version: '0.0.0',
    environment: 'local',
    samplerRatio: 1,
    exporter,
    exportDelayMs: 10,
  });
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL, DELIVERY_SQL] });
  bus = commandBus(tdb, new CommandRegistry().register(createProcedure).seal());
  const index = TASKS.get('procedures.index');
  if (index === undefined) throw new Error('fixture task missing');
  delivery = deliveryHarness(tdb.db, consumers, {}, [index]);
  workerDb = jobDatabase(tdb.postgres);
  jobs = await startRunner(tdb.postgres, workerDb, delivery.tasks, {
    scheduler: delivery.scheduler,
  });
  const subscriptions = new SubscriptionRegistry();
  for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
  publisher = new OutboxPublisher({
    db: workerDb,
    scheduler: delivery.scheduler,
    subscriptions: subscriptions.seal(),
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    deadLetters,
    clock,
  });
});

afterAll(async () => {
  await jobs.runner.stop();
  await workerDb.end();
  await tdb.stop();
  await tracing.shutdown();
});

async function finished(): Promise<readonly ReadableSpan[]> {
  await tracing.flush();
  return exporter.getFinishedSpans();
}

const kernelSpan = (spans: readonly ReadableSpan[], name: string, correlationId: string) =>
  spans.find(
    (span) => span.name === name && span.attributes['pos.correlation_id'] === correlationId,
  );

const traceparentOf = (span: ReadableSpan) =>
  `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;

/** Every attribute value of every span, as text. */
const attributeText = (spans: readonly ReadableSpan[]) =>
  JSON.stringify(spans.map((span) => span.attributes));

describe('a command and the job it scheduled', () => {
  let tenantId: TenantId;
  let correlationId: string;

  beforeAll(async () => {
    tenantId = ids.next('tnt');
    const ctx = userContext(tenantId);
    correlationId = ctx.correlationId;
    const body = envelope('createProcedure', { title: 'Line clearance' });
    await bus.bus.execute({ routeName: body.command, body, ctx });
  });

  it('records the command span with allow-listed attributes', async () => {
    const command = kernelSpan(await finished(), 'pos.command', correlationId);
    expect(command?.attributes).toMatchObject({
      'pos.command': 'createProcedure',
      'pos.result': 'SUCCEEDED',
      'pos.principal_type': 'USER',
    });
    expect(command?.attributes['pos.surface']).toEqual(expect.any(String));
  });

  it('stores the command span as the job traceparent', async () => {
    const ctx = userContext(tenantId);
    const body = envelope('createProcedure', { title: LATER });
    await bus.bus.execute({ routeName: body.command, body, ctx });
    const command = kernelSpan(await finished(), 'pos.command', ctx.correlationId);
    const [job] = await jobRows(tdb, ctx.correlationId);
    expect(command).toBeDefined();
    expect(job?.payload.__pos['traceparent']).toBe(traceparentOf(command!));
  });

  it('runs the job attempt in a trace of its own linked to the command', async () => {
    await waitFor(
      () => jobs.log.finished.find((result) => result.correlationId === correlationId),
      15_000,
      'the procedures.index attempt',
    );
    const spans = await waitFor(async () => {
      const all = await finished();
      return kernelSpan(all, 'pos.job', correlationId) === undefined ? undefined : all;
    });
    const command = kernelSpan(spans, 'pos.command', correlationId)!;
    const job = kernelSpan(spans, 'pos.job', correlationId)!;
    expect(job.attributes).toMatchObject({
      'pos.task': 'procedures.index',
      'pos.attempt': 1,
      'pos.result': 'SUCCEEDED',
    });
    expect(job.parentSpanContext).toBeUndefined();
    expect(job.spanContext().traceId).not.toBe(command.spanContext().traceId);
    expect(job.links.map((link) => link.context)).toEqual([
      expect.objectContaining({
        traceId: command.spanContext().traceId,
        spanId: command.spanContext().spanId,
      }),
    ]);
  });

  it('traces its statements without values or the tenant', async () => {
    const spans = await finished();
    const command = kernelSpan(spans, 'pos.command', correlationId)!;
    const statements = spans.filter(
      (span) =>
        span.instrumentationScope.name.includes('pg') &&
        span.spanContext().traceId === command.spanContext().traceId,
    );
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
      expect(Object.keys(statement.attributes)).not.toContain('db.postgresql.values');
    }
    expect(attributeText(spans)).not.toContain(tenantId);
  });
});

describe('a published event and its delivery', () => {
  let tenantId: TenantId;
  let eventId: PrefixedId<'obx'>;

  beforeAll(async () => {
    tenantId = ids.next('tnt');
    [eventId] = (await writeEvents(tdb, tenantId, [started()])) as [PrefixedId<'obx'>];
    const batch = await publisher.publishOnce();
    if (!batch.published.some((event) => event.eventId === eventId)) {
      throw new Error(`${eventId} was not published`);
    }
  });

  it('runs the delivery under a job span linked to the publish batch', async () => {
    const outcome = await waitFor(
      () => delivery.outcomes.find((o) => o.eventId === eventId),
      15_000,
      `the delivery of ${eventId}`,
    );
    const spans = await waitFor(async () => {
      const all = await finished();
      return kernelSpan(all, 'pos.event.deliver', outcome.correlationId) === undefined
        ? undefined
        : all;
    });
    const publish = spans.find(
      (span) =>
        span.name === 'pos.outbox.publish' &&
        span.spanContext().spanId ===
          kernelSpan(spans, 'pos.job', outcome.correlationId)?.links[0]?.context.spanId,
    );
    const job = kernelSpan(spans, 'pos.job', outcome.correlationId)!;
    const deliver = kernelSpan(spans, 'pos.event.deliver', outcome.correlationId)!;
    expect(publish?.attributes['pos.batch_size']).toEqual(expect.any(Number));
    expect(publish?.parentSpanContext).toBeUndefined();
    expect(deliver.parentSpanContext?.spanId).toBe(job.spanContext().spanId);
    expect(deliver.attributes).toMatchObject({
      'pos.consumer': 'run-board',
      'pos.event_type': 'ExecutionStarted',
      'pos.result': 'PROCESSED',
      'pos.duplicate': false,
    });
    expect(attributeText(spans)).not.toContain(tenantId);
  });

  it('leaves no span for an idle poll', async () => {
    const before = (await finished()).filter((span) => span.name === 'pos.outbox.publish').length;
    const batch = await publisher.publishOnce();
    expect(batch.selected).toBe(0);
    const after = (await finished()).filter((span) => span.name === 'pos.outbox.publish').length;
    expect(after).toBe(before);
  });
});
