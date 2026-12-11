import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import type { NotificationHandlers, NotificationListener } from '@procedureos/kernel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_RECONNECT_DELAY_MS, PolicyChangeListener, reconnectDelayMs } from './policy-cache.js';
import type { PolicyListenerEvent } from './policy-cache.js';
import { policyChangedTenant } from './policy-repository.js';

const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');

type Session = { readonly handlers: NotificationHandlers; closed: boolean };

/** `Database.listen` on no database: opens sessions the test drives, or fails as told. */
function fakeListen() {
  const sessions: Session[] = [];
  const failures: Error[] = [];
  let gate: Promise<void> | undefined;
  const listen = async (
    _pool: string,
    _channels: readonly string[],
    handlers: NotificationHandlers,
  ): Promise<NotificationListener> => {
    await gate;
    const failure = failures.shift();
    if (failure !== undefined) throw failure;
    const session: Session = { handlers, closed: false };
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
let events: PolicyListenerEvent[];
let delays: number[];
let listener: PolicyChangeListener;

const last = () => db.sessions.at(-1);
const notify = (payload: string) => {
  last()?.handlers.onNotification('pos_policy_changed', payload);
};

beforeEach(() => {
  vi.useFakeTimers();
  db = fakeListen();
  evicted = [];
  events = [];
  delays = [];
  listener = new PolicyChangeListener({
    db: { listen: db.listen },
    policies: {
      invalidate: (tenantId?: TenantId) => evicted.push(tenantId ?? '*'),
    },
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

describe('PolicyChangeListener (T03-023)', () => {
  it('flushes on connect, then evicts the tenant each notification names', async () => {
    await listener.start();
    expect([listener.listening, evicted, events]).toEqual([
      true,
      ['*'],
      [{ type: 'listening', reconnected: false }],
    ]);
    notify(`${tenantA}:2`);
    notify(`${tenantB}:7`);
    // Nothing trustworthy in it: drop every tenant.
    notify('garbage');
    expect(evicted).toEqual(['*', tenantA, tenantB, '*']);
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
    notify(`${tenantA}:3`);
    expect(evicted.at(-1)).toBe(tenantA);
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
    expect(events.at(-1)).toEqual({ type: 'listening', reconnected: false });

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

    const retrying = new PolicyChangeListener({
      db: { listen: db.listen },
      policies: { invalidate: () => undefined },
    });
    db.failNext(1);
    await retrying.start();
    await retrying.close();
    await vi.advanceTimersByTimeAsync(MAX_RECONNECT_DELAY_MS);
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

describe('reconnectDelayMs', () => {
  it('draws full jitter over 100 ms·2^attempt, capped at 30 s', () => {
    expect(reconnectDelayMs(1, () => 0)).toBe(0);
    expect(reconnectDelayMs(1, () => 0.999)).toBe(199);
    expect(reconnectDelayMs(4, () => 0.5)).toBe(800);
    expect(reconnectDelayMs(20, () => 0.999)).toBe(29_970);
  });
});

describe('policyChangedTenant', () => {
  it('reads the tenant of a `<tenantId>:<versionNo>` payload, and nothing else', () => {
    expect(policyChangedTenant(`${tenantA}:12`)).toBe(tenantA);
    for (const payload of [
      '',
      tenantA,
      `${tenantA}:0`,
      `${tenantA}:x`,
      `${tenantA}:1:2`,
      `${ids.next('rol')}:1`,
      'tnt_nope:1',
    ]) {
      expect(policyChangedTenant(payload)).toBeNull();
    }
  });
});
