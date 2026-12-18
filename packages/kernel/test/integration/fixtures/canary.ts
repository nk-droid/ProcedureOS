import { Writable } from 'node:stream';
import { zSafeText } from '@procedureos/contracts';
import type { TenantId, TrustedContext } from '@procedureos/contracts';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { AggregateLockRegistry } from '../../../src/db/aggregate-locks.js';
import { txClient } from '../../../src/db/tx.js';
import type { Database } from '../../../src/db/tx.js';
import { PermanentError } from '../../../src/errors/permanent-error.js';
import { DeadLetterStore } from '../../../src/jobs/dead-letter.js';
import { TaskRegistry, defineTask } from '../../../src/jobs/define-task.js';
import { JobRunner } from '../../../src/jobs/runner.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import type { JobAttemptResult, JobHooks } from '../../../src/jobs/task-wrapper.js';
import { ConsumerRegistry, deliveryTask, subscribe } from '../../../src/outbox/delivery.js';
import type { DeliveryHooks, DeliveryOutcome } from '../../../src/outbox/delivery.js';
import { OutboxPublisher } from '../../../src/outbox/publisher.js';
import type { OutboxPublisherHooks } from '../../../src/outbox/publisher.js';
import { SubscriptionRegistry } from '../../../src/outbox/subscriptions.js';
import { KernelOutboxWriter } from '../../../src/outbox/writer.js';
import { CommandBus } from '../../../src/pipeline/command-bus.js';
import type { CommandBusHooks } from '../../../src/pipeline/command-bus.js';
import { defineCommand } from '../../../src/pipeline/define-command.js';
import { DomainRejection } from '../../../src/pipeline/domain-rejection.js';
import { fieldError } from '../../../src/pipeline/field-errors.js';
import { CommandRegistry } from '../../../src/pipeline/registry.js';
import { CursorCodec } from '../../../src/query/cursor.js';
import { defineQuery } from '../../../src/query/define-query.js';
import { keysetSql } from '../../../src/query/keyset.js';
import { QueryBus } from '../../../src/query/query-bus.js';
import type { QueryBusHooks } from '../../../src/query/query-bus.js';
import { QueryRegistry } from '../../../src/query/registry.js';
import { Secret } from '../../../src/config/secret.js';
import type { Canaries, PlantedCanary } from '../../../src/telemetry/canary.js';
import { createLogger } from '../../../src/telemetry/logger.js';
import {
  recordCommand,
  recordDelivery,
  recordJobFinished,
  recordJobStarted,
  recordPublishedBatch,
  recordQuery,
} from '../../../src/telemetry/metric-hooks.js';
import {
  KERNEL_METRICS,
  MemoryMetricBackend,
  MetricRegistry,
} from '../../../src/telemetry/metrics.js';
import type { KernelMetrics } from '../../../src/telemetry/metrics.js';
import { startTracing } from '../../../src/telemetry/tracing.js';
import type { Tracing } from '../../../src/telemetry/tracing.js';
import {
  logTenantUsage,
  meteredCommandHooks,
  meteredJobHooks,
  meteredOutboxHooks,
  meteredQueryHooks,
} from '../../../src/telemetry/usage.js';
import { UsageMeter } from '../../../src/usage/meter.js';
import { FakeAuthorizationService } from '../../../src/testing/authorization.js';
import { FakeFlagReader } from '../../../src/testing/flags.js';
import { createTestDatabase } from '../../../src/testing/db.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import { EVENTS, PROCEDURE_SQL, SALT, procedureRepository } from './command-bus.js';
import { clock, ids, jobDatabase, poolsConfig } from './jobs.js';

/**
 * The redaction canary suite's world (T02-042; S02-DR-122, S02-AC-019, S02-AC-039): commands,
 * queries, a task and an event consumer whose handlers read the canaries they were given and
 * misbehave with them in every way a module could (error messages, database errors quoting them,
 * refusals naming them), composed like the control plane composes the kernel, with every sink
 * captured: log lines of the kernel logger, spans of an in-memory exporter, metric series, the
 * telemetry hooks' own arguments, and the kernel tables.
 */

export const NOTE_FLAG = 'pos.canary.notes';
export const FILE_TASK = 'canary.file';
export const BOARD_CONSUMER = 'canary-board';

/** How the next handler treats the canaries it gets. */
export const COMMAND_BEHAVIOURS = [
  'ok',
  'domainRejection',
  'throw',
  'throwValue',
  'pgError',
  'uniqueViolation',
  'badEvent',
  'badJob',
  'badResult',
  'contention',
] as const;
export type CommandBehaviour = (typeof COMMAND_BEHAVIOURS)[number];

export const JOB_BEHAVIOURS = [
  'ok',
  'throw',
  'permanent',
  'pgError',
  'throwValue',
  'retry',
] as const;
export type JobBehaviour = (typeof JOB_BEHAVIOURS)[number];

export const DELIVERY_BEHAVIOURS = ['dispatch', 'dispatchRejected', 'throw', 'pgError'] as const;
export type DeliveryBehaviour = (typeof DELIVERY_BEHAVIOURS)[number];

export const QUERY_BEHAVIOURS = ['ok', 'throw', 'pgError'] as const;
export type QueryBehaviour = (typeof QUERY_BEHAVIOURS)[number];

/** A label map: client-chosen keys, which field-error paths may name. */
const Labels = z.record(z.string().max(120), zSafeText(240)).optional();

const NotePayload = z.strictObject({
  title: zSafeText(240, { min: 1 }),
  body: z.strictObject({
    text: zSafeText(2_000),
    tags: z.array(zSafeText(240)).max(4),
  }),
  labels: Labels,
  priority: z.enum(['LOW', 'HIGH']).optional(),
  // Token- and header-named fields: payload values like any other.
  authorization: z.string().max(400).optional(),
  forwarded: z.strictObject({ user: z.string().max(400), system: z.string().max(400) }).optional(),
});
export type NotePayload = z.output<typeof NotePayload>;

const EditPayload = z.strictObject({
  procedureId: z.string().max(64),
  title: zSafeText(240, { min: 1 }),
  labels: Labels,
});

const TouchPayload = z.strictObject({ procedureId: z.string().max(64), note: zSafeText(240) });

const FilePayload = z.strictObject({ procedureId: z.string().max(64) });

/** Thrown values carrying a canary: not every module throws `Error`s. */
const thrownValue = (canary: string) => ({ problem: canary, detail: [canary] });

/** A statement whose error message quotes the canary (`invalid input syntax for type integer`). */
async function castCanary(tx: Parameters<typeof txClient>[0], canary: string): Promise<void> {
  await txClient(tx).query('SELECT $1::integer AS n', [canary]);
}

/**
 * Behaviours the test sets before each request, and those of the job and delivery a note causes,
 * keyed by the note's title (known before the command runs; its ID is not).
 */
export type Script = {
  command: CommandBehaviour;
  query: QueryBehaviour;
  readonly jobs: Map<string, JobBehaviour>;
  readonly deliveries: Map<string, DeliveryBehaviour>;
  /** What each delivery's dispatch returned, by note title: `OK` or `<stage>:<code>`. */
  readonly dispatched: Map<string, string>;
};

/** Two logical attempts a second apart, for the `retry` job behaviour. */
const RETRY = { maxAttempts: 2, backoff: { baseMs: 1_000, capMs: 1_000 } } as const;

const procedures = procedureRepository();

function noteCommand(script: Script) {
  return defineCommand({
    name: 'canaryNote',
    payload: NotePayload,
    result: z.strictObject({ procedureId: z.string(), title: zSafeText(240) }),
    permission: 'procedure.author',
    allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
    flag: NOTE_FLAG,
    // Only the declared field reaches the COMMAND row.
    auditPayload: z.object({ priority: z.enum(['LOW', 'HIGH']).optional() }),
    async handler(ctx, payload) {
      const behaviour = script.command;
      const { title } = payload;
      const labelKey = Object.keys(payload.labels ?? {})[0] ?? 'none';
      switch (behaviour) {
        case 'domainRejection':
          throw new DomainRejection('PRECONDITION_FAILED', {
            fieldErrors: [
              fieldError(['payload', 'labels', labelKey], 'INVALID_FORMAT'),
              fieldError(['payload', 'title'], 'TOO_BIG'),
            ],
            reason: `refused ${title}`,
          });
        case 'throw':
          throw new Error(`could not file ${title}`);
        case 'throwValue':
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- a module throwing data
          throw thrownValue(title);
        case 'pgError':
          await castCanary(ctx.tx, title);
          break;
        case 'contention':
          throw Object.assign(new Error(`serialization failure on ${title}`), { code: '40001' });
        case 'ok':
        case 'uniqueViolation':
        case 'badEvent':
        case 'badJob':
        case 'badResult':
          break;
      }
      const id = ctx.ids.next('prc');
      await procedures.insert(ctx.tx, { id, state: 'DRAFT', title });
      if (behaviour === 'uniqueViolation') {
        await procedures.insert(ctx.tx, { id, state: 'DRAFT', title });
      }
      ctx.transition({
        aggregate: { type: 'procedure', id },
        before: null,
        after: { state: 'DRAFT', revision: 1 },
      });
      ctx.emit({
        eventType: 'ProcedureCreated',
        schemaVersion: 1,
        aggregate: { type: 'procedure', id, revision: 1 },
        data: { procedureId: behaviour === 'badEvent' ? title.repeat(3) : id },
      });
      ctx.schedule({
        task: FILE_TASK,
        payload: behaviour === 'badJob' ? { procedureId: id, title } : { procedureId: id },
        ...(script.jobs.get(title) === 'retry' ? RETRY : {}),
      });
      return {
        result: { procedureId: id, title: behaviour === 'badResult' ? title.repeat(9) : title },
        revisions: { [`procedure:${id}`]: 1 },
      };
    },
  });
}

const editCommand = defineCommand({
  name: 'canaryEdit',
  payload: EditPayload,
  result: z.strictObject({ procedureId: z.string(), revision: z.number().int() }),
  permission: 'procedure.author',
  readPermission: 'procedure.read',
  requireExpected: true,
  async resource(tx, payload) {
    const row = await procedures.findById(tx, payload.procedureId);
    return row === null ? null : { ref: { kind: 'PROCEDURE', id: row.id } };
  },
  async handler(ctx, payload) {
    const locked = ctx.locked.get(`procedure:${payload.procedureId}`);
    if (locked === undefined) throw new Error(`not locked: ${payload.title}`);
    await txClient(ctx.tx).query(
      'UPDATE public.it_bus_procedures SET title = $2, revision = revision + 1 WHERE id = $1',
      [payload.procedureId, payload.title],
    );
    ctx.transition({
      aggregate: { type: 'procedure', id: payload.procedureId },
      before: { state: 'DRAFT', revision: locked.revision },
      after: { state: 'DRAFT', revision: locked.revision + 1 },
    });
    return {
      result: { procedureId: payload.procedureId, revision: locked.revision + 1 },
      revisions: { [`procedure:${payload.procedureId}`]: locked.revision + 1 },
    };
  },
});

/** Dispatched by the board consumer, as its `SYSTEM_JOB`, in the delivery's transaction. */
const touchCommand = defineCommand({
  name: 'canaryTouch',
  payload: TouchPayload,
  result: z.strictObject({ touched: z.boolean() }),
  permission: 'procedure.author',
  allowedPrincipals: ['SYSTEM_JOB'],
  handler: () => Promise.resolve({ result: { touched: true }, revisions: {} }),
});

const NoteItem = z.strictObject({ id: z.string(), title: z.string() });

function listQuery(script: Script) {
  return defineQuery({
    name: 'canaryNotes',
    params: z.strictObject({ search: zSafeText(240).optional(), labels: Labels }),
    kind: 'LIST',
    result: NoteItem,
    permission: 'procedure.read',
    flag: NOTE_FLAG,
    sort: { keys: ['title'], direction: 'asc' },
    async handler(ctx, params, page) {
      const search = params.search ?? '';
      switch (script.query) {
        case 'throw':
          throw new Error(`no notes like ${search}`);
        case 'pgError':
          await castCanary(ctx.tx, search);
          break;
        case 'ok':
          break;
      }
      const keyset = keysetSql(page, ['title', 'id'], 1);
      const { rows } = await txClient(ctx.tx).query<z.infer<typeof NoteItem>>(
        `SELECT id, title FROM public.it_bus_procedures
          ${keyset.where === null ? '' : `WHERE ${keyset.where}`}
          ORDER BY ${keyset.orderBy} LIMIT ${String(page.fetch)}`,
        [...keyset.params],
      );
      return rows;
    },
  });
}

const getQuery = defineQuery({
  name: 'canaryNoteById',
  params: z.strictObject({ procedureId: z.string().max(64) }),
  kind: 'GET',
  result: NoteItem,
  permission: 'procedure.read',
  auditRead: true,
  async resource(tx, params) {
    const row = await procedures.findById(tx, params.procedureId);
    return row === null ? null : { ref: { kind: 'PROCEDURE', id: row.id } };
  },
  async handler(ctx, params) {
    const row = await procedures.findById(ctx.tx, params.procedureId);
    if (row === null) throw new Error(`vanished ${params.procedureId}`);
    return { id: row.id, title: row.title };
  },
});

/** One captured span, as plain data: what an exporter would send. */
export type SpanRecord = {
  readonly name: string;
  readonly scope: string;
  readonly attributes: unknown;
  readonly status: unknown;
  readonly events: unknown;
  readonly links: unknown;
};

const spanRecord = (span: ReadableSpan): SpanRecord => ({
  name: span.name,
  scope: span.instrumentationScope.name,
  attributes: span.attributes,
  status: span.status,
  events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
  links: span.links.map((link) => ({ attributes: link.attributes })),
});

/** The settled attempts and deliveries, as the hooks reported them. */
export type Settled = {
  readonly attempts: JobAttemptResult[];
  readonly deliveries: DeliveryOutcome[];
};

/** Columns that name who acted: an `identity` canary (an accountId) may be stored there. */
export const IDENTITY_SINKS: ReadonlySet<string> = new Set([
  'audit.principal',
  'idempotency.principal',
  'jobs.principal',
]);

/**
 * Sinks an identity canary may reach (AUD-003 records who acted; idempotency keys are scoped to
 * the principal; a job acts for the user who scheduled it). Every other canary is exempt nowhere.
 */
export const exemptIdentity = (sink: string, canary: PlantedCanary): boolean =>
  canary.kind === 'identity' && IDENTITY_SINKS.has(sink);

type Row = Record<string, unknown>;

/** `columns` of `row`, and the rest. */
function pick(row: Row, columns: readonly string[]): [Row, Row] {
  const picked = Object.entries(row).filter(([key]) => columns.includes(key));
  const rest = Object.entries(row).filter(([key]) => !columns.includes(key));
  return [Object.fromEntries(picked), Object.fromEntries(rest)];
}

/** Each row's `columns` apart from the rest of it. */
function split(rows: readonly Row[], columns: readonly string[]): [Row[], Row[]] {
  const pairs = rows.map((row) => pick(row, columns));
  return [pairs.map(([, rest]) => rest), pairs.map(([picked]) => picked)];
}

/** The `__pos` fields naming a principal or an installation: who scheduled the job. */
const JOB_IDENTITY = ['onBehalfOf', 'installationId', 'cloudId'];

/** Job rows with the identity fields of `payload.__pos` split off. */
function splitJobs(rows: readonly Row[]): [Row[], Row[]] {
  const pairs = rows.map((row): [Row, Row] => {
    const payload = (row['payload'] ?? {}) as { __pos?: Row } & Row;
    const [identity, pos] = pick(payload.__pos ?? {}, JOB_IDENTITY);
    return [identity, { ...row, payload: { ...payload, __pos: pos } }];
  });
  return [pairs.map(([, rest]) => rest), pairs.map(([identity]) => identity)];
}

export class CanaryHarness {
  readonly exporter = new InMemorySpanExporter();
  readonly lines: string[] = [];
  /** Every argument a telemetry hook received: what any composition could log. */
  readonly hookArgs: unknown[] = [];
  /** Graphile's own error and warning messages, unfiltered. */
  readonly runnerLogs: string[] = [];
  readonly backend = new MemoryMetricBackend();
  readonly settled: Settled = { attempts: [], deliveries: [] };
  readonly script: Script = {
    command: 'ok',
    query: 'ok',
    jobs: new Map(),
    deliveries: new Map(),
    dispatched: new Map(),
  };
  readonly authz = new FakeAuthorizationService().allow('procedure.author').allow('procedure.read');
  readonly flags = new FakeFlagReader().set(NOTE_FLAG, true);
  /** Fails the next transaction the command bus opens (S7), then lets the rest through. */
  failNextTx: Error | undefined;

  #tdb: TestDatabase | undefined;
  #tracing: Tracing | undefined;
  #workerDb: Database | undefined;
  #runner: JobRunner | undefined;
  #publisher: OutboxPublisher | undefined;
  #bus: CommandBus | undefined;
  #queries: QueryBus | undefined;
  readonly logger: Logger;
  readonly metrics: KernelMetrics;
  /** Per-tenant usage, flushed by the test as `tenant.usage` lines (S02-DR-126). */
  readonly usage: UsageMeter;
  readonly commands: CommandRegistry;
  readonly queryRegistry: QueryRegistry;

  constructor() {
    const lines = this.lines;
    this.logger = createLogger(
      { level: 'debug', service: 'pos-kernel-canary', role: 'worker', env: 'dev' },
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString('utf8'));
          callback();
        },
      }),
    );
    // No timer: the test flushes when it reads the lines.
    this.usage = new UsageMeter({ clock, onFlush: logTenantUsage(this.logger) });
    this.commands = new CommandRegistry()
      .register(noteCommand(this.script))
      .register(editCommand)
      .register(touchCommand)
      .seal();
    this.queryRegistry = new QueryRegistry()
      .register(listQuery(this.script))
      .register(getQuery)
      .seal();
    this.metrics = new MetricRegistry({
      backend: this.backend,
      labelValues: {
        command: this.commands.names(),
        query: this.queryRegistry.names(),
        task: [FILE_TASK, 'pos.event.deliver'],
        consumer: [BOARD_CONSUMER],
        event_type: [...new Set([...EVENTS.values()].map((event) => event.type))],
        cron: [],
        flag: [NOTE_FLAG],
        route: [],
        fit_reason: [],
        inbound_kind: [],
      },
    }).define(KERNEL_METRICS);
  }

  get tdb(): TestDatabase {
    if (this.#tdb === undefined) throw new Error('harness not started');
    return this.#tdb;
  }

  get bus(): CommandBus {
    if (this.#bus === undefined) throw new Error('harness not started');
    return this.#bus;
  }

  get queries(): QueryBus {
    if (this.#queries === undefined) throw new Error('harness not started');
    return this.#queries;
  }

  get publisher(): OutboxPublisher {
    if (this.#publisher === undefined) throw new Error('harness not started');
    return this.#publisher;
  }

  #seen(arg: unknown): void {
    this.hookArgs.push(arg);
  }

  /** Logs everything a hook hands over: the allow-list decides what stays. */
  #commandHooks(): CommandBusHooks {
    return {
      onCompleted: (summary) => {
        this.#seen(summary);
        recordCommand(this.metrics, summary);
        switch (summary.result) {
          case 'SUCCEEDED':
            this.logger.info({ ...summary }, 'command.succeeded');
            return;
          case 'REPLAYED':
            this.logger.info({ ...summary }, 'command.replayed');
            return;
          case 'REJECTED':
            this.logger.info({ ...summary }, 'command.rejected');
        }
      },
      onTxRetry: (reason) => {
        this.#seen(reason);
        this.metrics.pos_tx_retries_total.inc({ reason });
      },
      onInvariant: (invariant, security) => {
        this.#seen({ invariant, security });
        this.metrics.pos_kernel_invariant_violations_total.inc({ invariant });
        this.logger.warn({ reason: invariant }, 'security.invariant_violation');
      },
      onRejectionWriteFailed: (failure) => {
        this.#seen(failure);
        this.logger.error({ ...failure, err: failure.error }, 'audit.rejection_write_failed');
      },
    };
  }

  #queryHooks(): QueryBusHooks {
    return {
      onCompleted: (summary) => {
        this.#seen(summary);
        recordQuery(this.metrics, summary);
        this.logger.info({ ...summary }, 'query.served');
      },
    };
  }

  #jobHooks(): JobHooks {
    return {
      onAttemptStarted: (attempt) => {
        this.#seen(attempt);
        recordJobStarted(this.metrics, attempt);
        this.logger.debug({ ...attempt }, 'job.started');
      },
      onAttemptFinished: (result) => {
        this.#seen(result);
        recordJobFinished(this.metrics, result);
        this.settled.attempts.push(result);
        switch (result.outcome) {
          case 'SUCCEEDED':
            this.logger.info({ ...result }, 'job.succeeded');
            return;
          case 'RETRY_SCHEDULED':
          case 'PHYSICAL_RETRY':
            this.logger.warn({ ...result }, 'job.retry_scheduled');
            return;
          case 'DEAD_LETTERED':
            this.logger.warn({ ...result }, 'job.dead_lettered');
        }
      },
      onInvariant: (invariant) => {
        this.#seen(invariant);
        this.logger.warn({ reason: invariant }, 'security.invariant_violation');
      },
    };
  }

  #deliveryHooks(): DeliveryHooks {
    return {
      onDelivered: (outcome) => {
        this.#seen(outcome);
        recordDelivery(this.metrics, outcome);
        this.settled.deliveries.push(outcome);
        this.logger.info({ ...outcome }, 'event.delivered');
      },
      onInvariant: (invariant, security) => {
        this.#seen({ invariant, security });
        this.logger.warn({ reason: invariant }, 'security.invariant_violation');
      },
    };
  }

  #publisherHooks(): OutboxPublisherHooks {
    return {
      onBatch: (batch) => {
        this.#seen(batch);
        recordPublishedBatch(this.metrics, batch);
        this.logger.debug({ count: batch.published.length }, 'outbox.batch_published');
        for (const failure of batch.failures) {
          this.logger.warn({ ...failure }, 'outbox.fanout_failed');
        }
      },
      onBatchFailed: (failure) => {
        this.#seen(failure);
        this.logger.warn({ ...failure }, 'outbox.fanout_failed');
      },
      onListener: (event) => {
        this.#seen(event);
      },
    };
  }

  async start(): Promise<void> {
    this.#tracing = await startTracing({
      serviceName: 'pos-kernel-canary',
      role: 'test',
      version: '0.0.0',
      environment: 'local',
      samplerRatio: 1,
      exporter: this.exporter,
      exportDelayMs: 10,
    });
    const tdb = await createTestDatabase({ setupSql: [PROCEDURE_SQL] });
    this.#tdb = tdb;
    const workerDb = jobDatabase(tdb.postgres);
    this.#workerDb = workerDb;

    const audit = new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    });
    const locks = new AggregateLockRegistry();
    locks.register(procedures.aggregateLock);
    const failing: Pick<Database, 'withTenantTx'> = {
      withTenantTx: (ctx, options, fn) => {
        const failure = this.failNextTx;
        if (failure !== undefined) {
          this.failNextTx = undefined;
          return Promise.reject(failure);
        }
        return tdb.db.withTenantTx(ctx, options, fn);
      },
    };

    const script = this.script;
    const tasks = new TaskRegistry().register(
      defineTask({
        key: FILE_TASK,
        payload: FilePayload,
        scope: 'TENANT',
        maxAttempts: 1,
        async handler(ctx, payload) {
          await ctx.withTenantTx(async (tx) => {
            const row = await procedures.findById(tx, payload.procedureId);
            const title = row?.title ?? 'missing';
            switch (script.jobs.get(title) ?? 'ok') {
              case 'ok':
                return;
              case 'retry':
                if (ctx.attempt === 1) throw new Error(`first attempt at ${title}`);
                return;
              case 'throw':
                throw new Error(`could not file ${title}`);
              case 'permanent':
                throw new PermanentError('NOTE_REFUSED', `refused ${title}`);
              case 'pgError':
                await castCanary(tx, title);
                return;
              case 'throwValue':
                // eslint-disable-next-line @typescript-eslint/only-throw-error -- a task throwing data
                throw thrownValue(title);
            }
          });
        },
      }),
    );
    const scheduler = new KernelJobScheduler({ tasks, ids });
    const bus = new CommandBus({
      registry: this.commands,
      db: failing,
      flags: this.flags,
      authz: this.authz,
      locks,
      audit,
      outbox: new KernelOutboxWriter({ ids, events: EVENTS }),
      events: EVENTS,
      jobs: scheduler,
      clock,
      ids,
      pseudonymSalt: SALT,
      hooks: meteredCommandHooks(this.#commandHooks(), this.usage),
    });
    this.#bus = bus;

    const consumers = new ConsumerRegistry()
      .register(
        subscribe({
          consumerKey: BOARD_CONSUMER,
          eventTypes: ['ProcedureCreated'],
          ordering: 'NONE',
          maxAttempts: 1,
          async handler(ctx, event) {
            const { procedureId } = FilePayload.parse(event.data);
            const row = await procedures.findById(ctx.tx, procedureId);
            const title = row?.title ?? 'missing';
            const behaviour = script.deliveries.get(title) ?? 'dispatch';
            switch (behaviour) {
              case 'dispatch':
              case 'dispatchRejected': {
                const outcome = await ctx.dispatch({
                  command: 'canaryTouch',
                  payload:
                    behaviour === 'dispatch'
                      ? { procedureId, note: title }
                      : { procedureId, note: title.repeat(9), [title]: title },
                });
                script.dispatched.set(
                  title,
                  outcome.ok ? 'OK' : `${outcome.rejection.stage}:${outcome.rejection.code}`,
                );
                return;
              }
              case 'throw':
                throw new Error(`board refused ${title}`);
              case 'pgError':
                await castCanary(ctx.tx, title);
            }
          },
        }),
      )
      .seal();
    tasks.register(
      deliveryTask({
        db: tdb.db,
        consumers,
        events: EVENTS,
        audit,
        scheduler,
        ids,
        commands: bus,
        hooks: this.#deliveryHooks(),
      }),
    );
    tasks.seal();

    const deadLetters = new DeadLetterStore({ ids, clock });
    this.#runner = new JobRunner({
      db: workerDb,
      scheduler,
      audit,
      deadLetters,
      clock,
      environment: 'development',
      hooks: meteredJobHooks(this.#jobHooks(), this.usage),
      pools: poolsConfig(tdb.postgres),
      tasks,
      queueGcIntervalMs: 0,
      shutdownAbortTimeoutMs: 1_000,
      onRunnerLog: (level, message) => {
        this.runnerLogs.push(message);
        const reason = message.split('\n', 1)[0] ?? '';
        if (level === 'error') this.logger.error({ reason }, 'worker.runner_error');
        else this.logger.warn({ reason }, 'worker.runner_warning');
      },
    });
    await this.#runner.start();

    const subscriptions = new SubscriptionRegistry();
    for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
    this.#publisher = new OutboxPublisher({
      db: workerDb,
      scheduler,
      subscriptions: subscriptions.seal(),
      audit,
      deadLetters,
      clock,
      hooks: meteredOutboxHooks(this.#publisherHooks(), this.usage),
    });

    this.#queries = new QueryBus({
      registry: this.queryRegistry,
      db: tdb.db,
      flags: this.flags,
      authz: this.authz,
      cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]), clock),
      audit,
      clock,
      onInvariant: (invariant, security) => {
        this.#seen({ invariant, security });
        this.logger.warn({ reason: invariant }, 'security.invariant_violation');
      },
      hooks: meteredQueryHooks(this.#queryHooks(), this.usage),
    });
  }

  async stop(): Promise<void> {
    await this.#runner?.stop();
    await this.#workerDb?.end();
    await this.#tdb?.stop();
    await this.#tracing?.shutdown();
  }

  /** Exports the spans ended so far; those after the first `from`. */
  async spans(from = 0): Promise<SpanRecord[]> {
    await this.#tracing?.flush();
    return this.exporter.getFinishedSpans().slice(from).map(spanRecord);
  }

  /** Every series of every kernel metric: names, labels and values. */
  metricSeries(): Record<string, unknown> {
    return Object.fromEntries(this.backend.names.map((name) => [name, this.backend.series(name)]));
  }

  /**
   * The kernel tables' rows, split into sinks: who acted (`*.principal`) apart from the rest. The
   * idempotency records' `response_body` is left out: the stored replay of a success, which may
   * echo payload text a command returns (CONFIDENTIAL, S02 design §3.10), is the one store of a
   * canary the suite allows.
   */
  async tableSinks(correlationIds?: readonly string[]): Promise<Record<string, unknown>> {
    const sql = this.tdb.postgres.sql.bind(this.tdb.postgres);
    const only = correlationIds !== undefined;
    const params = only ? [[...correlationIds]] : [];
    const where = (column: string) => (only ? `WHERE ${column} = ANY($1::text[])` : '');
    const rows = (table: string) =>
      sql<Row>(`SELECT * FROM kernel.${table} ${where('correlation_id')}`, params);
    const [audit, outbox, idempotency, deadLetters, inbound] = await Promise.all([
      rows('audit_events'),
      rows('outbox_events'),
      rows('idempotency_records'),
      rows('dead_letter_items'),
      rows('inbound_events'),
    ]);
    const jobs = await sql<Row>(
      `SELECT j.*, q.queue_name
         FROM graphile_worker._private_jobs j
         LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
         ${where("j.payload->'__pos'->>'correlationId'")}`,
      params,
    );
    const [auditRest, auditPrincipal] = split(audit, [
      'principal_ref',
      'evaluated_principal',
      'on_behalf_of',
    ]);
    const [idempotencyRest, idempotencyPrincipal] = split(idempotency, [
      'principal_key',
      'response_body',
    ]);
    const [jobRest, jobPrincipal] = splitJobs(jobs);
    return {
      audit: auditRest,
      'audit.principal': auditPrincipal,
      outbox,
      idempotency: idempotencyRest,
      'idempotency.principal': idempotencyPrincipal.map((row) => row['principal_key']),
      jobs: jobRest,
      'jobs.principal': jobPrincipal,
      deadLetters,
      inbound,
    };
  }

  /** Publishes until the outbox has nothing pending. */
  async publishAll(): Promise<void> {
    for (;;) {
      const batch = await this.publisher.publishOnce();
      if (batch.selected === 0) return;
    }
  }

  /** Publishes everything, then waits until no job is left to run or retry. */
  async drain(timeoutMs: number): Promise<void> {
    await this.publishAll();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const [row] = await this.tdb.postgres.sql<{ pending: number }>(
        `SELECT count(*)::int AS pending FROM graphile_worker._private_jobs
          WHERE attempts < max_attempts`,
      );
      if ((row?.pending ?? 0) === 0) return;
      if (Date.now() > deadline) throw new Error(`${String(row?.pending)} jobs still pending`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Waits until `check` holds, polling every 20 ms. */
  async until<T>(check: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = check();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** A caller in `tenantId` whose accountId is an `identity` canary. */
export function callerContext(
  canaries: Canaries,
  tenantId: TenantId,
  overrides: Partial<TrustedContext> = {},
): TrustedContext {
  return {
    tenantId,
    workspace: 'LIVE',
    installationId: canaries.next('identity', 'ctx.installationId'),
    cloudId: canaries.next('identity', 'ctx.cloudId'),
    environment: 'development',
    principal: { type: 'USER', accountId: canaries.next('identity', 'principal.accountId') },
    surface: 'UI_GLOBAL_PAGE',
    tokens: { user: true, app: true },
    correlationId: ids.next('cor'),
    locale: 'en-US',
    timezone: 'UTC',
    receivedAt: clock.now(),
    ...overrides,
  };
}
