import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GracefulShutdown } from './shutdown.js';
import type { ShutdownEvent, ShutdownStep } from './shutdown.js';

const deferred = () => {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function harness(steps: readonly ShutdownStep[], deadlineMs = 10_000) {
  const exits: number[] = [];
  const events: ShutdownEvent[] = [];
  const shutdown = new GracefulShutdown({
    steps,
    deadlineMs,
    exit: (code) => exits.push(code),
    onEvent: (event) => events.push(event),
  });
  return { shutdown, exits, events };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('GracefulShutdown (S02-DR-092)', () => {
  it('turns readiness false on the first signal, before any step finishes', async () => {
    const jobs = deferred();
    const order: string[] = [];
    const { shutdown, exits, events } = harness([
      {
        name: 'jobs',
        run: async () => {
          order.push('jobs');
          await jobs.promise;
        },
      },
      {
        name: 'database',
        run: () => {
          order.push('database');
          return Promise.resolve();
        },
      },
    ]);
    const signals = new EventEmitter();
    shutdown.listen(signals);
    expect(shutdown.accepting).toBe(true);

    signals.emit('SIGTERM');
    expect(shutdown.accepting).toBe(false);
    expect(events[0]).toEqual({ type: 'started', signal: 'SIGTERM' });
    expect(order).toEqual(['jobs']);
    expect(exits).toEqual([]);

    jobs.resolve();
    await shutdown.done;
    expect(order).toEqual(['jobs', 'database']);
    expect(exits).toEqual([0]);
    expect(events.at(-1)).toMatchObject({ type: 'completed', signal: 'SIGTERM', exitCode: 0 });
  });

  it('exits 1 immediately on a second signal', () => {
    const { shutdown, exits, events } = harness([
      { name: 'jobs', run: () => new Promise(() => undefined) },
    ]);
    shutdown.trigger('SIGTERM');
    shutdown.trigger('SIGINT');
    expect(exits).toEqual([1]);
    expect(events.map((event) => event.type)).toEqual(['started', 'forced']);
  });

  it('runs the remaining steps after a failure and exits 1', async () => {
    const ran: string[] = [];
    const { shutdown, exits, events } = harness([
      { name: 'jobs', run: () => Promise.reject(new TypeError('boom')) },
      {
        name: 'database',
        run: () => {
          ran.push('database');
          return Promise.resolve();
        },
      },
    ]);
    shutdown.trigger('SIGTERM');
    await shutdown.done;
    expect(ran).toEqual(['database']);
    expect(events).toContainEqual({ type: 'step_failed', step: 'jobs', errorName: 'TypeError' });
    expect(exits).toEqual([1]);
  });

  it('exits 1 at the deadline when a step hangs', async () => {
    vi.useFakeTimers();
    const { shutdown, exits, events } = harness(
      [{ name: 'jobs', run: () => new Promise(() => undefined) }],
      30_000,
    );
    shutdown.trigger('SIGTERM');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([1]);
    expect(events.at(-1)).toMatchObject({ type: 'deadline_exceeded', step: 'jobs' });
  });

  it('never exits twice', async () => {
    const { shutdown, exits } = harness([]);
    shutdown.trigger('SIGTERM');
    await shutdown.done;
    shutdown.trigger('SIGTERM');
    expect(exits).toEqual([0]);
  });

  it('refuses a non-positive deadline', () => {
    expect(() => harness([], 0)).toThrow(/deadlineMs/);
  });
});
