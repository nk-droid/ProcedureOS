import type { Tx } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PermanentError } from '../errors/permanent-error.js';
import { DEFAULT_JOB_BACKOFF } from './backoff.js';
import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_TASK_TIMEOUT_MS,
  TaskDefinitionError,
  TaskRegistry,
  defineTask,
} from './define-task.js';
import type { DeadLetterItem, TaskSpec } from './define-task.js';

const payload = z.strictObject({ runId: z.string().max(40) });
const spec = (overrides: Partial<TaskSpec<typeof payload, 'TENANT'>> = {}) =>
  ({
    key: 'runtime.advance',
    payload,
    scope: 'TENANT',
    handler: () => Promise.resolve(),
    ...overrides,
  }) as TaskSpec<typeof payload, 'TENANT'>;

describe('defineTask', () => {
  it('applies defaults and freezes the definition', () => {
    const task = defineTask(spec());
    expect(Object.isFrozen(task)).toBe(true);
    expect(task).toMatchObject({
      key: 'runtime.advance',
      scope: 'TENANT',
      maxAttempts: DEFAULT_MAX_ATTEMPTS,
      timeoutMs: DEFAULT_TASK_TIMEOUT_MS,
      backoff: DEFAULT_JOB_BACKOFF,
    });
    expect(task.queueFor({ runId: 'r1' })).toBeUndefined();
  });

  it('derives the queue from the payload when asked to', () => {
    const task = defineTask(spec({ queue: (p) => `rt:${p.runId}` }));
    expect(task.queueFor({ runId: 'run_1' })).toBe('rt:run_1');
    expect(defineTask(spec({ queue: 'serial' })).queueFor({ runId: 'x' })).toBe('serial');
  });

  it('keeps the dead-letter item description a task declares', async () => {
    const task = defineTask(
      spec({
        deadLetterItem: (_tx, item) => Promise.resolve({ ...item, payload: { described: true } }),
      }),
    );
    expect('deadLetterItem' in defineTask(spec())).toBe(false);
    const item = { sourceKind: 'JOB', payload: {} } as unknown as DeadLetterItem;
    await expect(task.deadLetterItem?.(Object.freeze({}) as Tx, item)).resolves.toMatchObject({
      sourceKind: 'JOB',
      payload: { described: true },
    });
  });

  it.each([
    ['key', { key: 'Advance' }],
    ['key', { key: 'runtime' }],
    ['maxAttempts', { maxAttempts: 0 }],
    ['maxAttempts', { maxAttempts: 26 }],
    ['timeoutMs', { timeoutMs: 900_001 }],
    ['backoff', { backoff: { baseMs: 10, capMs: 1 } }],
    ['queue', { queue: 'has space' }],
    ['deadLetterItem', { deadLetterItem: 'copy' }],
  ])('rejects an invalid %s', (_field, overrides) => {
    expect(() =>
      defineTask(spec(overrides as Partial<TaskSpec<typeof payload, 'TENANT'>>)),
    ).toThrow(TaskDefinitionError);
  });
});

describe('TaskRegistry', () => {
  it('registers defined tasks once, until sealed', () => {
    const registry = new TaskRegistry();
    const task = defineTask(spec());
    registry.register(task);
    expect(registry.get('runtime.advance')).toBe(task);
    expect(() => registry.register(task)).toThrow(/already registered/);
    expect(() => registry.register({ ...task })).toThrow(/defineTask/);
    registry.seal();
    expect(() => registry.register(defineTask(spec({ key: 'runtime.other' })))).toThrow(/sealed/);
    expect(registry.keys()).toEqual(['runtime.advance']);
    expect(registry.definitions()).toEqual([task]);
  });
});

describe('PermanentError', () => {
  it('carries an UPPER_SNAKE code', () => {
    const error = new PermanentError('CONNECTION_REVOKED', 'connection was revoked');
    expect(error).toMatchObject({ name: 'PermanentError', code: 'CONNECTION_REVOKED' });
    expect(() => new PermanentError('revoked', 'x')).toThrow(TypeError);
  });
});
