import { KernelJobScheduler, TaskRegistry, UlidGenerator } from '@procedureos/kernel';
import { testForgeEventKind, testForgeEventTask } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import { composeForgeEvents } from './events.js';
import { CompositionError } from './ports.js';

/** T02-038: the process's Forge event kinds (IF-06). */
const ids = new UlidGenerator();
const db = {
  withTenantTx: () => Promise.reject(new Error('no database in this test')),
  withUnboundTx: () => Promise.reject(new Error('no database in this test')),
};

const compose = (
  tasks: TaskRegistry,
  register?: Parameters<typeof composeForgeEvents>[0]['register'],
) =>
  composeForgeEvents({
    db,
    scheduler: new KernelJobScheduler({ tasks, ids }),
    ids,
    tasks,
    ...(register === undefined ? {} : { register }),
  });

describe('composeForgeEvents', () => {
  it('registers no kind yet: S15 and S03 add theirs', () => {
    const { registry } = compose(new TaskRegistry().seal());
    expect(registry.sealed).toBe(true);
    expect(registry.kinds()).toEqual([]);
  });

  it('seals the kinds it is given against the process tasks', () => {
    const tasks = new TaskRegistry().register(testForgeEventTask()).seal();
    const { registry } = compose(tasks, (r) => r.registerForgeEventKind(testForgeEventKind()));
    expect(registry.kinds()).toEqual(['test-page-updated']);
  });

  it('refuses to compose a kind whose processor the process does not run', () => {
    expect(() =>
      compose(new TaskRegistry().seal(), (r) => r.registerForgeEventKind(testForgeEventKind())),
    ).toThrow(CompositionError);
  });
});
