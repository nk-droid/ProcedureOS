import { crc32 } from 'node:zlib';
import type { PrefixedId, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TaskRegistry, defineTask } from '../jobs/define-task.js';
import {
  DeliveryJobPayload,
  ORDERED_QUEUE_SHARDS,
  SubscriptionDefinitionError,
  SubscriptionRegistry,
  defineSubscription,
  deliveryJob,
  deliveryJobKey,
  deliveryQueue,
} from './subscriptions.js';
import type { SubscriptionSpec } from './subscriptions.js';

const spec = (overrides: Partial<SubscriptionSpec> = {}): SubscriptionSpec => ({
  consumerKey: 'runtime-timers',
  eventTypes: ['ExecutionStarted'],
  ordering: 'NONE',
  task: 'test.deliver',
  ...overrides,
});

const EVENT_ID = 'obx_01JF0000000000000000000001' as PrefixedId<'obx'>;
const TENANT = 'tnt_01JF0000000000000000000009' as TenantId;

const deliverTask = (key = 'test.deliver', scope: 'TENANT' | 'PLATFORM' = 'TENANT') =>
  defineTask({ key, payload: DeliveryJobPayload, scope, handler: () => Promise.resolve() });

describe('defineSubscription (S02-DR-082)', () => {
  it('sorts and freezes event types and keeps only the overrides given', () => {
    const subscription = defineSubscription(
      spec({ eventTypes: ['ExecutionStarted', 'ExecutionCompleted'], maxAttempts: 12 }),
    );
    expect(Object.isFrozen(subscription)).toBe(true);
    expect(Object.isFrozen(subscription.eventTypes)).toBe(true);
    expect(subscription).toEqual({
      consumerKey: 'runtime-timers',
      eventTypes: ['ExecutionCompleted', 'ExecutionStarted'],
      ordering: 'NONE',
      task: 'test.deliver',
      maxAttempts: 12,
    });
    expect(
      defineSubscription(spec({ backoff: { baseMs: 2_000, capMs: 900_000 }, timeoutMs: 30_000 })),
    ).toMatchObject({ backoff: { baseMs: 2_000, capMs: 900_000 }, timeoutMs: 30_000 });
  });

  it.each([
    ['a key with a dot', { consumerKey: 'analytics.trace' }, 'consumerKey'],
    ['a short key', { consumerKey: 'ab' }, 'consumerKey'],
    ['a key over 64 characters', { consumerKey: `a${'b'.repeat(64)}` }, 'consumerKey'],
    ['an unknown ordering', { ordering: 'FIFO' }, 'ordering'],
    ['a malformed task key', { task: 'deliver' }, 'task'],
    ['no event types', { eventTypes: [] }, 'at least one'],
    ['a type outside the catalog', { eventTypes: ['ProcedureDeleted'] }, 'S00 catalog'],
    ['a malformed type', { eventTypes: ['executionStarted'] }, 'S00 catalog'],
    ['a repeated type', { eventTypes: ['ExecutionStarted', 'ExecutionStarted'] }, 'repeats'],
    ['too many attempts', { maxAttempts: 26 }, 'maxAttempts'],
    ['an inverted backoff', { backoff: { baseMs: 5_000, capMs: 1_000 } }, 'capMs'],
    ['a zero timeout', { timeoutMs: 0 }, 'timeoutMs'],
  ] as const)('refuses %s', (_name, overrides, problem) => {
    expect(() => defineSubscription(spec(overrides as Partial<SubscriptionSpec>))).toThrow(
      expect.objectContaining({
        name: 'SubscriptionDefinitionError',
        message: expect.stringContaining(problem) as unknown,
      }),
    );
  });
});

describe('SubscriptionRegistry', () => {
  const timers = defineSubscription(spec());
  const audit = defineSubscription(
    spec({ consumerKey: 'audit-trail', eventTypes: ['ExecutionStarted', 'TaskAssigned'] }),
  );

  it('matches subscriptions by event type in consumer-key order', () => {
    const registry = new SubscriptionRegistry().register(timers).register(audit).seal();
    expect(registry.sealed).toBe(true);
    expect(registry.keys()).toEqual(['audit-trail', 'runtime-timers']);
    expect(registry.matching('ExecutionStarted')).toEqual([audit, timers]);
    expect(registry.matching('TaskAssigned')).toEqual([audit]);
    expect(registry.matching('ProcedureCreated')).toEqual([]);
    expect(registry.get('runtime-timers')).toBe(timers);
    expect(registry.subscriptions()).toEqual([audit, timers]);
  });

  it('refuses duplicates, hand-made subscriptions and late registration', () => {
    const registry = new SubscriptionRegistry().register(timers);
    expect(() => registry.register(defineSubscription(spec()))).toThrow(/already registered/);
    expect(() => registry.register({ ...timers, consumerKey: 'hand-made' })).toThrow(
      /defineSubscription/,
    );
    registry.seal();
    expect(() => registry.register(audit)).toThrow(SubscriptionDefinitionError);
  });

  it('checks that each delivery task is a TENANT task taking delivery payloads', () => {
    const registry = new SubscriptionRegistry().register(timers).seal();
    const withTask = (task: ReturnType<typeof deliverTask>) =>
      new TaskRegistry().register(task).seal();
    expect(() => {
      registry.checkTasks(withTask(deliverTask()));
    }).not.toThrow();
    expect(() => {
      registry.checkTasks(new TaskRegistry().seal());
    }).toThrow(/test.deliver is not a registered task/);
    expect(() => {
      registry.checkTasks(withTask(deliverTask('test.deliver', 'PLATFORM')));
    }).toThrow(/must be a TENANT task/);
    const narrow = defineTask({
      key: 'test.deliver',
      payload: z.strictObject({ runId: z.string().max(40) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    });
    expect(() => {
      registry.checkTasks(new TaskRegistry().register(narrow).seal());
    }).toThrow(/does not accept delivery payloads/);
  });
});

describe('delivery jobs (S02-DR-081)', () => {
  it('keys each job by consumer and event in preserve_run_at mode', () => {
    const subscription = defineSubscription(spec({ maxAttempts: 12, timeoutMs: 30_000 }));
    expect(
      deliveryJob(subscription, { eventId: EVENT_ID, tenantId: TENANT, partitionKey: 'run:r1' }),
    ).toEqual({
      task: 'test.deliver',
      payload: { eventId: EVENT_ID, consumerKey: 'runtime-timers' },
      tenantId: TENANT,
      jobKey: `evt:runtime-timers:${EVENT_ID}`,
      jobKeyMode: 'preserve_run_at',
      maxAttempts: 12,
      timeoutMs: 30_000,
    });
    expect(deliveryJobKey('audit-trail', EVENT_ID)).toBe(`evt:audit-trail:${EVENT_ID}`);
  });

  it('shards REVISION_MONOTONIC deliveries into 32 queues by partition key', () => {
    const ordered = defineSubscription(spec({ ordering: 'REVISION_MONOTONIC' }));
    const queues = new Set<string>();
    for (let n = 0; n < 500; n += 1) {
      const partitionKey = `execution:run_${String(n)}`;
      const queue = deliveryQueue(ordered, partitionKey);
      expect(queue).toBe(`ord:runtime-timers:${String(crc32(partitionKey) % 32)}`);
      expect(deliveryQueue(ordered, partitionKey)).toBe(queue);
      queues.add(queue ?? '');
    }
    expect(queues.size).toBe(ORDERED_QUEUE_SHARDS);
    expect(deliveryQueue(defineSubscription(spec()), 'execution:run_1')).toBeUndefined();
    expect(
      deliveryJob(ordered, { eventId: EVENT_ID, tenantId: TENANT, partitionKey: 'run:r1' }).queue,
    ).toBe(`ord:runtime-timers:${String(crc32('run:r1') % 32)}`);
  });
});
