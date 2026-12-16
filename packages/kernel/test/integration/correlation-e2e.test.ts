import { Writable } from 'node:stream';
import type { CommandEnvelope, CorrelationId, TenantId, Tx } from '@procedureos/contracts';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import type { Logger } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Database } from '../../src/db/tx.js';
import { defineTask } from '../../src/jobs/define-task.js';
import type { JobHooks } from '../../src/jobs/task-wrapper.js';
import { ConsumerRegistry, subscribe } from '../../src/outbox/delivery.js';
import type { DeliveryHooks } from '../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../src/outbox/publisher.js';
import type { OutboxDeadLetterSink } from '../../src/outbox/publisher.js';
import { SubscriptionRegistry } from '../../src/outbox/subscriptions.js';
import type { CommandBus, CommandBusHooks } from '../../src/pipeline/command-bus.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import { createLogger } from '../../src/telemetry/logger.js';
import { startTracing } from '../../src/telemetry/tracing.js';
import type { Tracing } from '../../src/telemetry/tracing.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import {
  PROCEDURE_SQL,
  commandBus,
  envelope,
  procedureRepository,
  userContext,
} from './fixtures/command-bus.js';
import { auditWriter, deliveryHarness } from './fixtures/delivery.js';
import type { DeliveryHarness } from './fixtures/delivery.js';
import { clock, ids, jobDatabase, startRunner, waitFor } from './fixtures/jobs.js';
import type { JobHarness } from './fixtures/jobs.js';

/**
 * T02-043 (S02-AC-041, S02-DR-010): one correlation ID joins a UI command, the event it emits, the
 * delivery of that event, the job the consumer schedules and the internal command the job
 * dispatches, in every sink: log lines of the kernel logger, the outbox row, the job rows, the
 * inbound ledger, the idempotency records, both commands' audit rows and linked spans. Each sink
 * is read by tenant, not by correlation, so a hop that started a correlation of its own would
 * show up as a second ID.
 *
 * A client cannot choose the ID: the HTTP layer replaces a malformed `x-pos-correlation-id` and
 * never logs it (control-plane `server.test.ts`, `canary-http.property.test.ts`); here, an ID put
 * in the command body is refused before any transaction and reaches no sink. The LIVE variant on a
 * dev site (`apps/web/e2e/live/s02-correlation.spec.ts`) waits for the S21 Playwright harness.
 */
const INDEXER = 'procedure-indexer';
const INDEX_TASK = 'procedures.reindex';

const ProcedureRef = z.strictObject({ procedureId: z.string().max(64) });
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
    ctx.emit({
      eventType: 'ProcedureCreated',
      schemaVersion: 1,
      aggregate: { type: 'procedure', id, revision: 1 },
      data: { procedureId: id },
    });
    return { result: { procedureId: id }, revisions: { [`procedure:${id}`]: 1 } };
  },
});

/** Dispatched by the reindex job as its `SYSTEM_JOB`. */
const indexProcedure = defineCommand({
  name: 'indexProcedure',
  payload: ProcedureRef,
  result: z.strictObject({ indexed: z.boolean() }),
  permission: 'procedure.author',
  allowedPrincipals: ['SYSTEM_JOB'],
  handler: () => Promise.resolve({ result: { indexed: true }, revisions: {} }),
});

/**
 * Handlers that wait for the test, so it can read the job row each runs while the row is locked:
 * Graphile deletes a job once it completes.
 */
class Gates {
  readonly #held = new Map<string, () => void>();

  hold(name: string): Promise<void> {
    return new Promise((resolve) => this.#held.set(name, resolve));
  }

  async reached(name: string): Promise<void> {
    await waitFor(() => (this.#held.has(name) ? true : undefined), 15_000, `the ${name} handler`);
  }

  release(name: string): void {
    this.#held.get(name)?.();
    this.#held.delete(name);
  }
}

const gates = new Gates();
const exporter = new InMemorySpanExporter();
const lines: string[] = [];
const logger: Logger = createLogger(
  { level: 'debug', service: 'pos-kernel-correlation', role: 'worker', env: 'dev' },
  new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  }),
);

/** The composition's telemetry hooks, as the control plane logs them. */
const commandHooks: CommandBusHooks = {
  onCompleted: (summary) => {
    if (summary.result === 'REJECTED') logger.info({ ...summary }, 'command.rejected');
    else logger.info({ ...summary }, 'command.succeeded');
  },
};
const jobHooks: JobHooks = {
  onAttemptStarted: (attempt) => {
    logger.debug({ ...attempt }, 'job.started');
  },
  onAttemptFinished: (result) => {
    if (result.outcome === 'SUCCEEDED') logger.info({ ...result }, 'job.succeeded');
    else logger.warn({ ...result }, 'job.failed');
  },
};
const deliveryHooks: DeliveryHooks = {
  onDelivered: (outcome) => {
    logger.info({ ...outcome }, 'event.delivered');
  },
};

let tracing: Tracing;
let tdb: TestDatabase;
let bus: CommandBus;
let delivery: DeliveryHarness;
let jobs: JobHarness;
let workerDb: Database;
let publisher: OutboxPublisher;

const consumers = new ConsumerRegistry()
  .register(
    subscribe({
      consumerKey: INDEXER,
      eventTypes: ['ProcedureCreated'],
      ordering: 'NONE',
      async handler(ctx, event) {
        const { procedureId } = ProcedureRef.parse(event.data);
        await gates.hold('deliver');
        ctx.schedule({
          task: INDEX_TASK,
          payload: { procedureId },
          jobKey: `index:${procedureId}`,
        });
      },
    }),
  )
  .seal();

const reindexTask = defineTask({
  key: INDEX_TASK,
  payload: ProcedureRef,
  scope: 'TENANT',
  maxAttempts: 1,
  async handler(ctx, payload) {
    await gates.hold('reindex');
    // The job's own idempotency key: a re-run replays the committed command (S02-DR-027).
    const outcome = await bus.dispatch(
      ctx.trusted,
      {
        command: 'indexProcedure',
        schemaVersion: '1',
        commandId: ids.next('cor').slice('cor_'.length),
        idempotencyKey: `job:${ctx.jobKey}`,
        payload,
      },
      { signal: ctx.signal },
    );
    if (!outcome.ok) throw new Error(`indexProcedure refused with ${outcome.rejection.code}`);
  },
});

const noDeadLetters: OutboxDeadLetterSink = {
  deadLetterEvent: () => Promise.reject(new Error('no fan-out fails here')),
  resolvePublished: (_tx: Tx) => Promise.resolve([]),
};

beforeAll(async () => {
  tracing = await startTracing({
    serviceName: 'pos-kernel-correlation',
    role: 'test',
    version: '0.0.0',
    environment: 'local',
    samplerRatio: 1,
    exporter,
    exportDelayMs: 10,
  });
  tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
  delivery = deliveryHarness(tdb.db, consumers, { hooks: deliveryHooks }, [reindexTask]);
  bus = commandBus(
    tdb,
    new CommandRegistry().register(createProcedure).register(indexProcedure).seal(),
    () => ({ jobs: delivery.scheduler, hooks: commandHooks }),
  ).bus;
  workerDb = jobDatabase(tdb.postgres);
  jobs = await startRunner(tdb.postgres, workerDb, delivery.tasks, {
    scheduler: delivery.scheduler,
    hooks: jobHooks,
  });
  const subscriptions = new SubscriptionRegistry();
  for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
  publisher = new OutboxPublisher({
    db: workerDb,
    scheduler: delivery.scheduler,
    subscriptions: subscriptions.seal(),
    audit: auditWriter(),
    deadLetters: noDeadLetters,
    clock,
  });
});

afterAll(async () => {
  await jobs.runner.stop();
  await workerDb.end();
  await tdb.stop();
  await tracing.shutdown();
});

type LogLine = Record<string, unknown> & { readonly msg: string };

async function finished(): Promise<readonly ReadableSpan[]> {
  await tracing.flush();
  return exporter.getFinishedSpans();
}

const traceparentOf = (span: ReadableSpan) =>
  `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;

type JobRow = {
  id: string;
  task: string;
  key: string;
  payload: { data: unknown; __pos: Record<string, unknown> };
};

/** The tenant's job rows of `task`, as stored (before Graphile deletes them on completion). */
const jobRows = (tenantId: TenantId, task: string) =>
  tdb.postgres.sql<JobRow>(
    `SELECT j.id::text AS id, t.identifier AS task, j.key, j.payload
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE j.payload->'__pos'->>'tenantId' = $1 AND t.identifier = $2`,
    [tenantId, task],
  );

/** The tenant's kernel rows; read by tenant so a stray correlation would show. */
async function tenantRows(tenantId: TenantId) {
  const sql = tdb.postgres.sql.bind(tdb.postgres);
  const [audit, outbox, inbound, idempotency, deadLetters] = await Promise.all([
    sql<{
      kind: string;
      command: string | null;
      command_id: string | null;
      principal_type: string;
      surface: string;
      aggregate_id: string | null;
      correlation_id: string;
      causation_id: string | null;
    }>(
      `SELECT kind, command, command_id, principal_type, surface, aggregate_id, correlation_id,
              causation_id
         FROM kernel.audit_events WHERE tenant_id = $1 ORDER BY seq`,
      [tenantId],
    ),
    sql<{
      id: string;
      event_type: string;
      aggregate_id: string;
      correlation_id: string;
      causation_id: string | null;
      envelope: Record<string, unknown>;
    }>(
      `SELECT id, event_type, aggregate_id, correlation_id, causation_id, envelope
         FROM kernel.outbox_events WHERE tenant_id = $1 ORDER BY id`,
      [tenantId],
    ),
    sql<{ consumer_key: string; dedupe_key: string; status: string; correlation_id: string }>(
      `SELECT consumer_key, dedupe_key, status, correlation_id
         FROM kernel.inbound_events WHERE tenant_id = $1`,
      [tenantId],
    ),
    sql<{ command: string; idempotency_key: string; command_id: string; correlation_id: string }>(
      `SELECT command, idempotency_key, command_id, correlation_id
         FROM kernel.idempotency_records WHERE tenant_id = $1 ORDER BY created_at, command`,
      [tenantId],
    ),
    sql<{ id: string }>('SELECT id FROM kernel.dead_letter_items WHERE tenant_id = $1', [tenantId]),
  ]);
  return { audit, outbox, inbound, idempotency, deadLetters };
}

/** Every row of the tenant in the kernel tables and the job queue, as text. */
async function tenantText(tenantId: TenantId): Promise<string> {
  const tables = [
    'kernel.audit_events',
    'kernel.outbox_events',
    'kernel.inbound_events',
    'kernel.idempotency_records',
    'kernel.dead_letter_items',
  ];
  const dumps = await Promise.all(
    tables.map((table) =>
      tdb.postgres.sql<{ row: unknown }>(
        `SELECT row_to_json(t) AS row FROM ${table} t WHERE tenant_id = $1`,
        [tenantId],
      ),
    ),
  );
  const queued = await tdb.postgres.sql<{ row: unknown }>(
    `SELECT row_to_json(j) AS row FROM graphile_worker._private_jobs j
      WHERE j.payload->'__pos'->>'tenantId' = $1`,
    [tenantId],
  );
  return JSON.stringify([...dumps.flat(), ...queued]);
}

describe('a UI command whose event schedules a job that dispatches a command', () => {
  let tenantId: TenantId;
  let correlationId: CorrelationId;
  let body: CommandEnvelope;
  let responseCorrelation: string;
  let procedureId: string;
  let deliveryJob: JobRow;
  let reindexJob: JobRow;
  let logs: LogLine[];
  let spans: readonly ReadableSpan[];

  beforeAll(async () => {
    tenantId = ids.next('tnt');
    const ctx = userContext(tenantId);
    correlationId = ctx.correlationId;
    const fromLine = lines.length;
    const fromSpan = (await finished()).length;

    body = envelope('createProcedure', { title: 'Line clearance' });
    const response = await bus.execute({ routeName: body.command, body, ctx });
    responseCorrelation = response.body.correlationId;
    procedureId = ProcedureRef.parse(response.body.result).procedureId;

    const batch = await publisher.publishOnce();
    if (batch.published.length !== 1) throw new Error('the event was not published');
    await gates.reached('deliver');
    [deliveryJob] = (await jobRows(tenantId, 'pos.event.deliver')) as [JobRow];
    gates.release('deliver');
    await gates.reached('reindex');
    [reindexJob] = (await jobRows(tenantId, INDEX_TASK)) as [JobRow];
    gates.release('reindex');

    const parse = () => lines.slice(fromLine).map((line) => JSON.parse(line) as LogLine);
    // Both attempts settled, and the five spans that carry the correlation ended.
    logs = await waitFor(
      () => {
        const parsed = parse();
        const settled = parsed.filter((line) => line.msg === 'job.succeeded');
        return settled.length === 2 ? parsed : undefined;
      },
      30_000,
      'both job attempts',
    );
    spans = await waitFor(async () => {
      const all = (await finished()).slice(fromSpan);
      const correlated = all.filter((span) => span.attributes['pos.correlation_id'] !== undefined);
      return correlated.length === 5 ? all : undefined;
    });
  });

  /** The kernel span named `name` whose `key` attribute is `value`. */
  const span = (name: string, key?: string, value?: string): ReadableSpan => {
    const found = spans.find(
      (candidate) =>
        candidate.name === name && (key === undefined || candidate.attributes[key] === value),
    );
    if (found === undefined) throw new Error(`no ${name} span`);
    return found;
  };

  it('carries the one correlation ID into every sink (S02-AC-041)', async () => {
    const rows = await tenantRows(tenantId);
    const correlated = logs.filter((line) => line['correlationId'] !== undefined);
    const correlatedSpans = spans.filter(
      (candidate) => candidate.attributes['pos.correlation_id'] !== undefined,
    );
    expect({
      response: responseCorrelation,
      logs: [...new Set(correlated.map((line) => line['correlationId']))],
      outbox: rows.outbox.flatMap((row) => [row.correlation_id, row.envelope['correlationId']]),
      jobs: [deliveryJob, reindexJob].map((job) => job.payload.__pos['correlationId']),
      inbound: rows.inbound.map((row) => row.correlation_id),
      idempotency: rows.idempotency.map((row) => row.correlation_id),
      audit: rows.audit.map((row) => row.correlation_id),
      spans: [
        ...new Set(correlatedSpans.map((candidate) => candidate.attributes['pos.correlation_id'])),
      ],
    }).toEqual({
      response: correlationId,
      logs: [correlationId],
      outbox: [correlationId, correlationId],
      jobs: [correlationId, correlationId],
      inbound: [correlationId],
      idempotency: [correlationId, correlationId],
      audit: [correlationId, correlationId, correlationId],
      spans: [correlationId],
    });
    expect(
      correlated.map((line) => {
        const subject = line['command'] ?? line['task'];
        return `${line.msg}:${typeof subject === 'string' ? subject : ''}`;
      }),
    ).toEqual(
      expect.arrayContaining([
        'command.succeeded:createProcedure',
        'job.started:pos.event.deliver',
        'event.delivered:',
        'job.succeeded:pos.event.deliver',
        `job.started:${INDEX_TASK}`,
        'command.succeeded:indexProcedure',
        `job.succeeded:${INDEX_TASK}`,
      ]),
    );
    expect(correlatedSpans.map((candidate) => candidate.name).sort()).toEqual([
      'pos.command',
      'pos.command',
      'pos.event.deliver',
      'pos.job',
      'pos.job',
    ]);
    expect(rows.deadLetters).toEqual([]);
  });

  it('records both commands, each with what caused it (S02-DR-010)', async () => {
    const { audit, outbox, inbound, idempotency } = await tenantRows(tenantId);
    const [event] = outbox as [(typeof outbox)[number]];
    expect(event).toMatchObject({ event_type: 'ProcedureCreated', aggregate_id: procedureId });
    // The UI command starts the chain; its event is joined to its transition by aggregate.
    expect(audit.slice(0, 2)).toEqual([
      {
        kind: 'COMMAND',
        command: 'createProcedure',
        command_id: body.commandId,
        principal_type: 'USER',
        surface: 'UI_GLOBAL_PAGE',
        aggregate_id: null,
        correlation_id: correlationId,
        causation_id: null,
      },
      expect.objectContaining({
        kind: 'TRANSITION',
        principal_type: 'USER',
        aggregate_id: procedureId,
        correlation_id: correlationId,
      }),
    ]);
    // The delivery and the job its consumer scheduled are caused by the event.
    expect(deliveryJob).toMatchObject({
      key: `${tenantId}:evt:${INDEXER}:${event.id}`,
      payload: { data: { eventId: event.id }, __pos: { causationId: event.id } },
    });
    expect(inbound).toEqual([
      expect.objectContaining({ consumer_key: INDEXER, dedupe_key: event.id, status: 'PROCESSED' }),
    ]);
    expect(reindexJob).toMatchObject({
      key: `${tenantId}:index:${procedureId}`,
      payload: { data: { procedureId }, __pos: { causationId: event.id } },
    });
    // The internal command acts as the job, under the job's idempotency key.
    expect(audit[2]?.command_id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(audit[2]).toEqual({
      kind: 'COMMAND',
      command: 'indexProcedure',
      command_id: audit[2]?.command_id,
      principal_type: 'SYSTEM_JOB',
      surface: 'WORKER',
      aggregate_id: null,
      correlation_id: correlationId,
      causation_id: event.id,
    });
    expect(audit).toHaveLength(3);
    expect(idempotency).toEqual([
      expect.objectContaining({
        command: 'createProcedure',
        idempotency_key: body.idempotencyKey,
        command_id: body.commandId,
      }),
      expect.objectContaining({
        command: 'indexProcedure',
        idempotency_key: `job:index:${procedureId}`,
        command_id: audit[2]?.command_id,
      }),
    ]);
  });

  it('links the spans of every hop', () => {
    const command = span('pos.command', 'pos.command', 'createProcedure');
    const publish = span('pos.outbox.publish');
    const deliveryAttempt = span('pos.job', 'pos.task', 'pos.event.deliver');
    const deliver = span('pos.event.deliver');
    const reindexAttempt = span('pos.job', 'pos.task', INDEX_TASK);
    const internal = span('pos.command', 'pos.command', 'indexProcedure');

    expect(command.attributes).toMatchObject({
      'pos.principal_type': 'USER',
      'pos.surface': 'UI_GLOBAL_PAGE',
      'pos.result': 'SUCCEEDED',
    });
    // The publish batch starts a trace; the delivery attempt links to it.
    expect(publish.parentSpanContext).toBeUndefined();
    expect(deliveryJob.payload.__pos['traceparent']).toBe(traceparentOf(publish));
    expect(deliveryAttempt.links.map((link) => link.context.spanId)).toEqual([
      publish.spanContext().spanId,
    ]);
    expect(deliver.parentSpanContext?.spanId).toBe(deliveryAttempt.spanContext().spanId);
    // The job the consumer scheduled links to the delivery that scheduled it.
    expect(reindexJob.payload.__pos['traceparent']).toBe(traceparentOf(deliver));
    expect(reindexAttempt.parentSpanContext).toBeUndefined();
    expect(reindexAttempt.links.map((link) => link.context.spanId)).toEqual([
      deliver.spanContext().spanId,
    ]);
    // The internal command runs inside the job's trace.
    expect(internal.parentSpanContext?.spanId).toBe(reindexAttempt.spanContext().spanId);
    expect(internal.attributes).toMatchObject({
      'pos.principal_type': 'SYSTEM_JOB',
      'pos.surface': 'WORKER',
      'pos.result': 'SUCCEEDED',
    });
  });

  it('logs every hop inside the trace of its span', () => {
    const traceOf = (msg: string, key: string, value: string) =>
      logs.find((line) => line.msg === msg && line[key] === value)?.['traceId'];
    const command = span('pos.command', 'pos.command', 'createProcedure');
    const deliveryAttempt = span('pos.job', 'pos.task', 'pos.event.deliver');
    const reindexAttempt = span('pos.job', 'pos.task', INDEX_TASK);
    expect({
      createProcedure: traceOf('command.succeeded', 'command', 'createProcedure'),
      deliveryStarted: traceOf('job.started', 'task', 'pos.event.deliver'),
      delivered: traceOf('event.delivered', 'consumerKey', INDEXER),
      reindexStarted: traceOf('job.started', 'task', INDEX_TASK),
      indexProcedure: traceOf('command.succeeded', 'command', 'indexProcedure'),
      reindexSucceeded: traceOf('job.succeeded', 'task', INDEX_TASK),
    }).toEqual({
      createProcedure: command.spanContext().traceId,
      deliveryStarted: deliveryAttempt.spanContext().traceId,
      delivered: deliveryAttempt.spanContext().traceId,
      reindexStarted: reindexAttempt.spanContext().traceId,
      indexProcedure: reindexAttempt.spanContext().traceId,
      reindexSucceeded: reindexAttempt.spanContext().traceId,
    });
  });
});

describe('a correlation ID the client puts in the command body', () => {
  it('is refused before any transaction and reaches no sink', async () => {
    const tenantId = ids.next('tnt');
    const ctx = userContext(tenantId);
    const smuggled = ids.next('cor');
    const fromLine = lines.length;
    const fromSpan = (await finished()).length;
    const body = {
      ...envelope('createProcedure', { title: 'Line clearance' }),
      correlationId: smuggled,
    };

    await expect(bus.execute({ routeName: 'createProcedure', body, ctx })).rejects.toMatchObject({
      stage: 'S3',
    });

    const rows = await tenantRows(tenantId);
    expect(rows.audit).toEqual([
      expect.objectContaining({
        kind: 'REJECTION',
        command: 'createProcedure',
        correlation_id: ctx.correlationId,
      }),
    ]);
    expect(rows.outbox.map((row) => [row.event_type, row.correlation_id])).toEqual([
      ['CommandRejected', ctx.correlationId],
    ]);
    expect(rows.idempotency).toEqual([]);
    const logged = lines.slice(fromLine).map((line) => JSON.parse(line) as LogLine);
    expect(logged.map((line) => [line.msg, line['correlationId']])).toEqual([
      ['command.rejected', ctx.correlationId],
    ]);
    const traced = (await finished()).slice(fromSpan);
    expect(
      traced.find((candidate) => candidate.name === 'pos.command')?.attributes[
        'pos.correlation_id'
      ],
    ).toBe(ctx.correlationId);
    expect(lines.slice(fromLine).join('\n')).not.toContain(smuggled);
    expect(JSON.stringify(traced.map((candidate) => candidate.attributes))).not.toContain(smuggled);
    expect(await tenantText(tenantId)).not.toContain(smuggled);
  });
});
