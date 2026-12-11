import { buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Secret } from '../config/secret.js';
import { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { UlidGenerator } from '../ids/ulid-generator.js';
import { TaskRegistry } from '../jobs/define-task.js';
import { KernelJobScheduler } from '../jobs/scheduler.js';
import {
  ConsumerRegistry,
  DEFAULT_DELIVERY_BACKOFF,
  DEFAULT_DELIVERY_MAX_ATTEMPTS,
  DEFAULT_DELIVERY_TIMEOUT_MS,
  DELIVERY_TASK,
  DeliveryTaskPayload,
  deliveryTask,
  subscribe,
} from './delivery.js';
import type { ConsumerSpec } from './delivery.js';
import { SubscriptionDefinitionError, SubscriptionRegistry } from './subscriptions.js';

const ids = new UlidGenerator();
const handler = () => Promise.resolve();
const spec = (overrides: Partial<ConsumerSpec> = {}): ConsumerSpec => ({
  consumerKey: 'run-board',
  eventTypes: ['ExecutionStarted'],
  ordering: 'NONE',
  handler,
  ...overrides,
});

const ExecutionStarted = defineEvent({
  type: 'ExecutionStarted',
  schemaVersion: 1,
  producer: 'S10',
  data: z.strictObject({ runId: z.string().max(64) }),
});
const EVENTS = buildEventRegistry([ExecutionStarted]);

/** Pools connect lazily: nothing here reaches a database. */
const db = new Database({
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: 'delivery-unit',
  DATABASE_URL_APP: new Secret('postgres://pos_app@127.0.0.1:1/none'),
  DATABASE_URL_KERNEL: new Secret('postgres://pos_kernel@127.0.0.1:1/none'),
  DB_POOL_APP_MAX: 1,
  DB_POOL_KERNEL_MAX: 1,
  DB_SSL_MODE: 'disable',
});

const taskOptions = (consumers: ConsumerRegistry) => {
  const tasks = new TaskRegistry();
  return {
    db,
    consumers,
    events: EVENTS,
    audit: { appendMany: () => Promise.resolve([]) },
    scheduler: new KernelJobScheduler({ tasks, ids }),
    ids,
  };
};

describe('subscribe (S02-DR-082)', () => {
  it('declares a frozen consumer of the delivery task with only the overrides given', () => {
    const consumer = subscribe(spec({ ordering: 'REVISION_MONOTONIC', maxAttempts: 5 }));
    expect(Object.isFrozen(consumer)).toBe(true);
    expect(consumer.subscription).toEqual({
      consumerKey: 'run-board',
      eventTypes: ['ExecutionStarted'],
      ordering: 'REVISION_MONOTONIC',
      task: DELIVERY_TASK,
      maxAttempts: 5,
    });
  });

  it.each([
    ['a dotted key', { consumerKey: 'run.board' }, 'consumerKey'],
    ['an event type outside the catalog', { eventTypes: ['RunDeleted'] }, 'S00 catalog'],
    ['an unknown ordering', { ordering: 'FIFO' }, 'ordering'],
    ['too many attempts', { maxAttempts: 26 }, 'maxAttempts'],
    ['no handler', { handler: undefined }, 'handler'],
  ])('rejects %s', (_case, overrides, problem) => {
    expect(() => subscribe(spec(overrides as Partial<ConsumerSpec>))).toThrow(
      expect.objectContaining({
        name: 'SubscriptionDefinitionError',
        message: expect.stringContaining(problem) as string,
      }),
    );
  });

  it('hands the handler its context and event', async () => {
    const seen: unknown[] = [];
    const consumer = subscribe(
      spec({
        handler: (ctx, event) => {
          seen.push(ctx.consumerKey, event.eventType);
          return Promise.resolve();
        },
      }),
    );
    await consumer.handler(
      { consumerKey: 'run-board' } as Parameters<typeof consumer.handler>[0],
      { eventType: 'ExecutionStarted' } as Parameters<typeof consumer.handler>[1],
    );
    expect(seen).toEqual(['run-board', 'ExecutionStarted']);
  });
});

describe('ConsumerRegistry', () => {
  it('registers consumers once, until sealed, and lists their subscriptions by key', () => {
    const registry = new ConsumerRegistry();
    const board = subscribe(spec());
    const timeline = subscribe(spec({ consumerKey: 'run-timeline' }));
    registry.register(timeline).register(board);
    expect(registry.get('run-board')).toBe(board);
    expect(registry.keys()).toEqual(['run-board', 'run-timeline']);
    expect(registry.subscriptions()).toEqual([board.subscription, timeline.subscription]);
    expect(() => registry.register(board)).toThrow(/already registered/);
    expect(() => registry.register({ ...board })).toThrow(/subscribe\(\)/);
    registry.seal();
    expect(registry.sealed).toBe(true);
    expect(() => registry.register(subscribe(spec({ consumerKey: 'run-other' })))).toThrow(
      /sealed/,
    );
  });

  it('feeds a subscription registry the publisher accepts', () => {
    const consumers = new ConsumerRegistry().register(subscribe(spec())).seal();
    const subscriptions = new SubscriptionRegistry();
    for (const subscription of consumers.subscriptions()) subscriptions.register(subscription);
    const tasks = new TaskRegistry().register(deliveryTask(taskOptions(consumers))).seal();
    expect(() => {
      subscriptions.seal().checkTasks(tasks);
    }).not.toThrow();
  });
});

describe('deliveryTask (S02-DR-083)', () => {
  it('is a TENANT task with the S02-DR-082 delivery defaults', () => {
    const task = deliveryTask(taskOptions(new ConsumerRegistry().seal()));
    expect(task).toMatchObject({
      key: 'pos.event.deliver',
      scope: 'TENANT',
      maxAttempts: DEFAULT_DELIVERY_MAX_ATTEMPTS,
      backoff: DEFAULT_DELIVERY_BACKOFF,
      timeoutMs: DEFAULT_DELIVERY_TIMEOUT_MS,
    });
    expect([task.maxAttempts, task.backoff, task.timeoutMs]).toEqual([
      12,
      { baseMs: 2_000, capMs: 900_000 },
      30_000,
    ]);
    expect('deadLetterItem' in task).toBe(true);
  });

  it('needs a sealed consumer registry', () => {
    expect(() => deliveryTask(taskOptions(new ConsumerRegistry()))).toThrow(KernelInvariantError);
  });

  it('refuses a consumer of an event type it cannot parse', () => {
    const consumers = new ConsumerRegistry()
      .register(subscribe(spec({ eventTypes: ['ExecutionStarted', 'TaskAssigned'] })))
      .seal();
    expect(() => deliveryTask(taskOptions(consumers))).toThrow(SubscriptionDefinitionError);
  });

  it('accepts publisher payloads and replays carrying an event copy, nothing else', () => {
    const eventId = ids.next('obx');
    const job = { eventId, consumerKey: 'run-board' };
    expect(DeliveryTaskPayload.safeParse(job).success).toBe(true);
    const copy = ExecutionStarted.build({
      eventId,
      tenantId: ids.next('tnt'),
      aggregate: { type: 'execution', id: ids.next('run'), revision: 1 },
      occurredAt: '2026-12-11T10:00:00.000Z' as Instant,
      correlationId: ids.next('cor'),
      causationId: null,
      dataOrigin: 'LIVE',
      data: { runId: 'run_1' },
    });
    expect(DeliveryTaskPayload.safeParse({ ...job, envelope: copy }).success).toBe(true);
    expect(DeliveryTaskPayload.safeParse({ ...job, extra: true }).success).toBe(false);
    expect(DeliveryTaskPayload.safeParse({ ...job, envelope: { eventId } }).success).toBe(false);
  });
});
