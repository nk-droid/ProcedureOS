import { execFile } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { repoRoot, startTestPostgres } from '@procedureos/kernel/testing';
import type { TestPostgres } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** T02-009: the `migrate` role bundle (`dist/migrate.js`) end to end (S02-DR-058, S02-AC-023). */
const run = promisify(execFile);
const BUNDLE = join(repoRoot(), 'apps/control-plane/dist/migrate.js');
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
/** Fixed, non-secret test salt (32 bytes, base64). */
const SALT = Buffer.alloc(32, 7).toString('base64');

let server: TestPostgres;
let counter = 0;

type Result = { code: number; stdout: string; stderr: string; events: string[] };

async function migrate(db: TestPostgres, args: string[], env: Record<string, string> = {}) {
  const fullEnv = {
    PATH: process.env['PATH'] ?? '',
    POS_ENV: 'local',
    POS_INSTANCE_ID: 'vitest',
    DB_SSL_MODE: 'disable',
    TELEMETRY_PSEUDONYM_SALT: SALT,
    DATABASE_URL_MIGRATOR: db.url('pos_migrator'),
    ...env,
  };
  const result: Result = await run(process.execPath, [BUNDLE, ...args], { env: fullEnv }).then(
    ({ stdout, stderr }) => ({ code: 0, stdout, stderr, events: [] }),
    (error: unknown) => {
      const failed = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: failed.code ?? -1,
        stdout: failed.stdout ?? '',
        stderr: failed.stderr ?? '',
        events: [],
      };
    },
  );
  result.events = result.stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => (JSON.parse(line) as { event: string }).event);
  return result;
}

async function freshDatabase(): Promise<TestPostgres> {
  counter += 1;
  return server.createDatabase(`cli_${String(counter)}`);
}

function copyOfMigrations(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pos-cli-migrations-'));
  cpSync(MIGRATIONS, dir, { recursive: true });
  return dir;
}

beforeAll(async () => {
  if (!existsSync(BUNDLE)) throw new Error(`build the control plane first: ${BUNDLE} is missing`);
  server = await startTestPostgres();
});

afterAll(async () => {
  await server.stop();
});

describe('migrate bundle', () => {
  it('applies the repository migrations and installs Graphile Worker, then is a no-op', async () => {
    const db = await freshDatabase();
    const first = await migrate(db, ['up']);
    expect(first.code).toBe(0);
    expect(first.events).toEqual(
      expect.arrayContaining([
        'migrate.lock_acquired',
        'migrate.applied',
        'migrate.graphile_worker',
      ]),
    );

    const second = await migrate(db, ['up']);
    expect(second.code).toBe(0);
    expect(second.events).toContain('migrate.up_to_date');
    expect(second.events).not.toContain('migrate.applied');

    const ledger = await db.sql<{ name: string; applied_by: string }>(
      'SELECT name, applied_by FROM kernel.schema_migrations ORDER BY version',
    );
    expect(ledger.map((row) => row.name)).toEqual(
      readdirSync(MIGRATIONS)
        .filter((file) => file.endsWith('.sql'))
        .sort()
        .map((file) => file.replace(/\.sql$/, '')),
    );
    expect(new Set(ledger.map((row) => row.applied_by))).toEqual(new Set(['vitest']));
    const owner = await db.sql<{ owner: string }>(
      "SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname = 'graphile_worker'",
    );
    expect(owner).toEqual([{ owner: 'pos_kernel' }]);
  });

  it('reports status and verifies a clean database', async () => {
    const db = await freshDatabase();
    expect((await migrate(db, ['up'])).code).toBe(0);

    const status = await migrate(db, ['status']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('"state":"applied"');

    const verify = await migrate(db, ['verify']);
    expect(verify.code).toBe(0);
    expect(verify.events).toContain('migrate.verify_ok');
  });

  it('exits 3 when an applied file was edited', async () => {
    const db = await freshDatabase();
    const dir = copyOfMigrations();
    expect((await migrate(db, ['up', '--dir', dir])).code).toBe(0);
    appendFileSync(join(dir, '0001_kernel_bootstrap.sql'), '\n-- edited after apply\n');

    const verify = await migrate(db, ['verify', '--dir', dir]);
    expect(verify.code).toBe(3);
    expect(verify.events).toContain('migrate.verify_failed');
    expect((await migrate(db, ['up', '--dir', dir])).code).toBe(3);
  });

  it('exits 2 on an unknown command and 78 on invalid configuration', async () => {
    const db = await freshDatabase();
    const usage = await migrate(db, ['sideways']);
    expect(usage.code).toBe(2);
    expect(usage.stderr).toContain('usage: migrate');

    const config = await migrate(db, ['up'], { DATABASE_URL_MIGRATOR: 'not-a-url' });
    expect(config.code).toBe(78);
    expect(config.stderr).toContain('DATABASE_URL_MIGRATOR');
    expect(config.stderr).not.toContain('not-a-url');
  });
});
