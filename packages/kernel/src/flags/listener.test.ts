import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationHandlers, NotificationListener } from '../db/listen.js';
import { MAX_LISTEN_RETRY_MS } from '../outbox/publisher.js';
import { FLAGS_CHANNEL, FlagChangeListener } from './listener.js';
import type { FlagListenerEvent } from './listener.js';

type Session = {
  readonly channels: readonly string[];
  readonly handlers: NotificationHandlers;
  closed: boolean;
};

/** `Database.listen` on no database: opens sessions the test drives, or fails as told. */
function fakeListen() {
  const sessions: Session[] = [];
  const failures: Error[] = [];
  let gate: Promise<void> | undefined;
  const listen = async (
    _pool: string,
    channels: readonly string[],
    handlers: NotificationHandlers,
  ): Promise<NotificationListener> => {
    await gate;
    const failure = failures.shift();
    if (failure !== undefined) throw failure;
    const session: Session = { channels, handlers, closed: false };
    sessions.push(session);
    return {
      close: () => {
        session.closed = true;
        return Promise.resolve();
      },
    };
  };
  return {
    sessions,
    listen,
    failNext: (count: number) => {
      for (let i = 0; i < count; i += 1) failures.push(new Error('connect refused'));
    },
    hold: () => {
      let release: () => void = () => undefined;
      gate = new Promise((resolve) => (release = resolve));
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}

let db: ReturnType<typeof fakeListen>;
let evicted: string[];
let events: FlagListenerEvent[];
let delays: number[];
let listener: FlagChangeListener;

const last = () => db.sessions.at(-1);
const notify = (payload: string) => {
  last()?.handlers.onNotification(FLAGS_CHANNEL, payload);
};

beforeEach(() => {
  vi.useFakeTimers();
  db = fakeListen();
  evicted = [];
  events = [];
  delays = [];
  listener = new FlagChangeListener({
    db: { listen: db.listen },
    cache: { invalidate: (key?: string) => evicted.push(key ?? '*') },
    onEvent: (event) => events.push(event),
    retryDelayMs: (attempt) => {
      delays.push(attempt);
      return 1_000 * attempt;
    },
  });
});

afterEach(async () => {
  await listener.close();
  vi.useRealTimers();
});

describe('FlagChangeListener (S02-DR-110, E-23)', () => {
  it('flushes on connect, then evicts the key each notification names', async () => {
    await listener.start();
    expect([listener.listening, last()?.channels, evicted, events]).toEqual([
      true,
      ['pos_flags'],
      ['*'],
      [{ type: 'listening', reconnected: false }],
    ]);
    notify('pos.x.enabled');
    // Nothing trustworthy in it: drop every key.
    notify('not a key');
    expect(evicted).toEqual(['*', 'pos.x.enabled', '*']);
    expect(events.slice(1)).toEqual([
      { type: 'changed', key: 'pos.x.enabled' },
      { type: 'changed', key: undefined },
    ]);
  });

  it('reconnects after a loss and flushes everything again', async () => {
    await listener.start();
    last()?.handlers.onLost(new Error('terminated'));
    expect([listener.listening, events.at(-1)]).toEqual([
      false,
      { type: 'lost', errorName: 'Error' },
    ]);
    expect(delays).toEqual([1]);

    await vi.advanceTimersByTimeAsync(999);
    expect(db.sessions).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect([listener.listening, db.sessions.length, evicted]).toEqual([true, 2, ['*', '*']]);
    expect(events.at(-1)).toEqual({ type: 'listening', reconnected: true });
  });

  it('retries a failed connect with growing delays until it listens', async () => {
    db.failNext(2);
    await listener.start();
    expect([listener.listening, evicted]).toEqual([false, []]);
    expect(events).toEqual([
      { type: 'connect_failed', attempt: 1, retryInMs: 1_000, errorName: 'Error' },
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events.at(-1)).toMatchObject({ type: 'connect_failed', attempt: 2, retryInMs: 2_000 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect([listener.listening, evicted]).toEqual([true, ['*']]);

    // A success resets the backoff.
    last()?.handlers.onLost(new Error('terminated'));
    expect(delays).toEqual([1, 2, 1]);
  });

  it('closes its session and stops retrying', async () => {
    await listener.start();
    await listener.close();
    await listener.close();
    expect([last()?.closed, listener.listening, events.at(-1)]).toEqual([
      true,
      false,
      { type: 'closed' },
    ]);
    await listener.start();
    expect(db.sessions).toHaveLength(1);

    const retrying = new FlagChangeListener({
      db: { listen: db.listen },
      cache: { invalidate: () => undefined },
    });
    db.failNext(1);
    await retrying.start();
    await retrying.close();
    await vi.advanceTimersByTimeAsync(MAX_LISTEN_RETRY_MS);
    expect(db.sessions).toHaveLength(1);
  });

  it('closes a session that opens after close was called', async () => {
    const release = db.hold();
    const started = listener.start();
    const closing = listener.close();
    release();
    await Promise.all([started, closing]);
    expect([db.sessions.length, last()?.closed, listener.listening, evicted]).toEqual([
      1,
      true,
      false,
      [],
    ]);
  });
});
