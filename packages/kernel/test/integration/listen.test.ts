import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Secret } from '../../src/config/secret.js';
import type { NotificationHandlers } from '../../src/db/listen.js';
import type { PoolsConfig } from '../../src/db/pools.js';
import { Database } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import { startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** `Database.listen`: a dedicated LISTEN session outside the pools (S02-DR-081, S02-DR-158). */
let pg: TestPostgres;
let db: Database;

const config = (overrides: Partial<PoolsConfig> = {}): PoolsConfig => ({
  POS_ROLE: 'api',
  POS_INSTANCE_ID: 'it',
  DATABASE_URL_APP: new Secret(pg.url('pos_app')),
  DATABASE_URL_KERNEL: new Secret(pg.url('pos_kernel')),
  DB_POOL_APP_MAX: 2,
  DB_POOL_KERNEL_MAX: 1,
  DB_SSL_MODE: 'disable',
  ...overrides,
});

type Recorder = NotificationHandlers & {
  readonly received: string[];
  readonly lost: Error[];
};

function recorder(): Recorder {
  const received: string[] = [];
  const lost: Error[] = [];
  return {
    received,
    lost,
    onNotification: (channel, payload) => received.push(`${channel}:${payload}`),
    onLost: (error) => lost.push(error),
  };
}

const notify = (channel: string, payload: string) =>
  pg.sql('SELECT pg_notify($1, $2)', [channel, payload], 'pos_app');

/** Backends of LISTEN sessions, by their `application_name`. */
const listenerPids = async () =>
  (
    await pg.sql<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE application_name = 'pos-api-it-listen'`,
    )
  ).map((row) => row.pid);

beforeAll(async () => {
  pg = await startTestPostgres();
  db = new Database(config());
});

afterAll(async () => {
  await db.end();
  await pg.stop();
});

describe('Database.listen', () => {
  it('delivers committed notifications on every channel, never rolled-back ones', async () => {
    const r = recorder();
    const listener = await db.listen('app', ['pos_probe_a', 'pos_probe_b'], r);
    try {
      await notify('pos_probe_a', 'one');
      await pg.sql(
        `BEGIN; SELECT pg_notify('pos_probe_a', 'rolled-back'); ROLLBACK;`,
        [],
        'pos_app',
      );
      await notify('pos_probe_b', 'two');
      await notify('pos_probe_other', 'ignored');
      await expect.poll(() => r.received.length).toBe(2);
      expect(r.received).toEqual(['pos_probe_a:one', 'pos_probe_b:two']);
      expect(await listenerPids()).toHaveLength(1);
    } finally {
      await listener.close();
    }
    expect(r.lost).toEqual([]);
  });

  it('reports a lost connection once, and nothing after close', async () => {
    const r = recorder();
    await db.listen('app', ['pos_probe_a'], r);
    const [pid] = await listenerPids();
    await pg.sql('SELECT pg_terminate_backend($1)', [pid]);
    await expect.poll(() => r.lost.length).toBe(1);
    await notify('pos_probe_a', 'after-loss');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(r.received).toEqual([]);

    const closed = recorder();
    const listener = await db.listen('app', ['pos_probe_a'], closed);
    await listener.close();
    await listener.close();
    await notify('pos_probe_a', 'after-close');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([closed.received, closed.lost]).toEqual([[], []]);
    await expect.poll(listenerPids).toEqual([]);
  });

  it('refuses channels that are not lower-case identifiers', async () => {
    for (const channels of [[], ['Pos'], ['pos; DROP TABLE x'], ['a'.repeat(64)]]) {
      await expect(db.listen('app', channels, recorder())).rejects.toBeInstanceOf(
        KernelInvariantError,
      );
    }
  });

  it('fails with DEPENDENCY_UNAVAILABLE when it cannot connect', async () => {
    const wrong = new URL(pg.url('pos_app'));
    wrong.password = 'wrong';
    const broken = new Database(config({ DATABASE_URL_APP: new Secret(wrong.toString()) }));
    try {
      await expect(broken.listen('app', ['pos_probe_a'], recorder())).rejects.toSatisfy(
        (error: unknown) => error instanceof KernelError && error.code === 'DEPENDENCY_UNAVAILABLE',
      );
    } finally {
      await broken.end();
    }
  });

  it('is closed by end(), and refused afterwards', async () => {
    const own = new Database(config());
    const r = recorder();
    await own.listen('app', ['pos_probe_a'], r);
    expect(await listenerPids()).toHaveLength(1);
    // Still connecting when end() runs: closed as soon as it opens.
    const opening = own.listen('app', ['pos_probe_b'], recorder());
    await own.end();
    await expect(opening).rejects.toMatchObject({ invariant: 'db.ended' });
    await expect.poll(listenerPids).toEqual([]);
    expect(r.lost).toEqual([]);
    await expect(own.listen('app', ['pos_probe_a'], recorder())).rejects.toMatchObject({
      invariant: 'db.ended',
    });
  });
});
