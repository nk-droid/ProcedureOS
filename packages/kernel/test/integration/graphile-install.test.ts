import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger, runOnce } from 'graphile-worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installGraphileWorker } from '../../src/migrate/graphile.js';
import { migrateUp } from '../../src/migrate/runner.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-009 step 3: Graphile Worker schema owned by pos_kernel (SPK-04 Q04, PRG-DEC-01). */
let db: TestPostgres;
const events: { event: string; fields?: Record<string, unknown> | undefined }[] = [];

const run = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pos-migrate-'));
  copyFileSync(
    join(repoRoot(), 'apps/control-plane/migrations/0001_kernel_bootstrap.sql'),
    join(dir, '0001_kernel_bootstrap.sql'),
  );
  const connection = { connectionString: db.url('pos_migrator') };
  return migrateUp({
    ...connection,
    dir,
    appliedBy: 'vitest',
    buildVersion: '0.0.0-test',
    afterMigrations: () =>
      installGraphileWorker(connection, (event, fields) => events.push({ event, fields })),
  });
};

beforeAll(async () => {
  db = await startTestPostgres();
});

afterAll(async () => {
  await db.stop();
});

describe('installGraphileWorker', () => {
  it('installs the schema owned by pos_kernel', async () => {
    await run();
    const owners = await db.sql<{ owner: string }>(
      `SELECT DISTINCT c.relowner::regrole::text AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'graphile_worker'
       UNION
       SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'graphile_worker'`,
    );
    expect(owners).toEqual([{ owner: 'pos_kernel' }]);
    expect(events.at(-1)).toMatchObject({ event: 'migrate.graphile_worker' });
  });

  it('lets pos_kernel enqueue and run jobs, and keeps pos_app out', async () => {
    await db.sql("SELECT graphile_worker.add_job('pos.probe', '{}'::json)", [], 'pos_kernel');
    await expect(
      db.sql("SELECT graphile_worker.add_job('pos.probe', '{}'::json)", [], 'pos_app'),
    ).rejects.toThrow(/permission denied/);
    const ran: string[] = [];
    await runOnce({
      connectionString: db.url('pos_kernel'),
      logger: new Logger(() => () => undefined),
      taskList: {
        'pos.probe': () => {
          ran.push('ok');
          return Promise.resolve();
        },
      },
    });
    expect(ran).toEqual(['ok']);
  });

  it('upgrades idempotently on the next run', async () => {
    const version = () =>
      db.sql<{ id: number }>(
        'SELECT max(id) AS id FROM graphile_worker.migrations',
        [],
        'pos_kernel',
      );
    const before = await version();
    await expect(run()).resolves.toEqual([]);
    expect(await version()).toEqual(before);
    expect(events.filter((e) => e.event === 'migrate.graphile_worker')).toHaveLength(2);
  });
});
