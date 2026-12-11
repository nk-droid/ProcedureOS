import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChecksumDriftError,
  ContractPhaseBlockedError,
  MIGRATION_LOCK_KEY,
  MigrationFailedError,
  MigrationLockTimeoutError,
  migrateUp,
  migrationStatus,
  verifyMigrations,
} from '../../src/migrate/runner.js';
import type { MigrationRunnerOptions } from '../../src/migrate/runner.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-009: migration runner (S02-DR-058/059, S02-AC-023). */
let server: TestPostgres;
let counter = 0;

const KERNEL_BOOTSTRAP = join(
  repoRoot(),
  'apps/control-plane/migrations/0001_kernel_bootstrap.sql',
);

/** A migrations directory: the real 0001 plus synthetic files. */
function migrationsDir(extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'pos-migrate-'));
  copyFileSync(KERNEL_BOOTSTRAP, join(dir, '0001_kernel_bootstrap.sql'));
  for (const [name, sql] of Object.entries(extra)) writeFileSync(join(dir, name), sql);
  return dir;
}

async function freshDatabase(): Promise<TestPostgres> {
  counter += 1;
  return server.createDatabase(`migrate_${String(counter)}`);
}

const optionsFor = (db: TestPostgres, dir: string): MigrationRunnerOptions => ({
  connectionString: db.url('pos_migrator'),
  dir,
  appliedBy: 'vitest',
  buildVersion: '0.0.0-test',
});

const PROBE = {
  '0002_kernel_probe.sql':
    'CREATE TABLE IF NOT EXISTS public.probe (id int PRIMARY KEY, tenant_id text NOT NULL);\n',
};

beforeAll(async () => {
  server = await startTestPostgres();
});

afterAll(async () => {
  await server.stop();
});

describe('migrateUp', () => {
  it('applies pending files once, then nothing (S02-AC-023)', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir(PROBE);
    expect(await migrateUp(optionsFor(db, dir))).toEqual([
      '0001_kernel_bootstrap',
      '0002_kernel_probe',
    ]);
    expect(await migrateUp(optionsFor(db, dir))).toEqual([]);
    const ledger = await db.sql<{ version: number; applied_by: string; build_version: string }>(
      'SELECT version, applied_by, build_version FROM kernel.schema_migrations ORDER BY version',
    );
    expect(ledger).toEqual([
      { version: 1, applied_by: 'vitest', build_version: '0.0.0-test' },
      { version: 2, applied_by: 'vitest', build_version: '0.0.0-test' },
    ]);
    const readable = await db.sql(
      'SELECT count(*)::int AS n FROM kernel.schema_migrations',
      [],
      'pos_app',
    );
    expect(readable).toEqual([{ n: 2 }]);
  });

  it('serializes concurrent runners', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir({
      ...PROBE,
      '0003_kernel_slow.sql': 'SELECT pg_sleep(0.5);\n',
    });
    const results = await Promise.all([
      migrateUp(optionsFor(db, dir)),
      migrateUp(optionsFor(db, dir)),
    ]);
    expect(results.map((r) => r.length).sort()).toEqual([0, 3]);
    const [count] = await db.sql<{ n: number }>(
      'SELECT count(*)::int AS n FROM kernel.schema_migrations',
    );
    expect(count?.n).toBe(3);
  });

  it('exits 3 when an applied file changed, before applying anything', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir(PROBE);
    await migrateUp(optionsFor(db, dir));
    writeFileSync(
      join(dir, '0002_kernel_probe.sql'),
      `${PROBE['0002_kernel_probe.sql']}-- edited\n`,
    );
    writeFileSync(join(dir, '0003_kernel_next.sql'), 'CREATE TABLE public.next (id int);\n');
    const error = await migrateUp(optionsFor(db, dir)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChecksumDriftError);
    expect(error).toMatchObject({ exitCode: 3, drifted: ['0002_kernel_probe'] });
    expect(await db.sql("SELECT to_regclass('public.next') AS t")).toEqual([{ t: null }]);
  });

  it('exits 4 when another runner holds the lock too long', async () => {
    const db = await freshDatabase();
    const holder = new pg.Client({ connectionString: db.url('pos_migrator') });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      const error = await migrateUp({ ...optionsFor(db, migrationsDir()), lockWaitMs: 200 }).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(MigrationLockTimeoutError);
      expect(error).toMatchObject({ exitCode: 4 });
    } finally {
      await holder.end();
    }
  });

  it('rolls back a failing file and records nothing for it', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir({
      '0002_kernel_broken.sql':
        'CREATE TABLE public.half (id int);\nSELECT * FROM public.does_not_exist;\n',
    });
    const error = await migrateUp(optionsFor(db, dir)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MigrationFailedError);
    expect(error).toMatchObject({ exitCode: 1, message: '0002_kernel_broken failed' });
    expect(await db.sql("SELECT to_regclass('public.half') AS t")).toEqual([{ t: null }]);
    expect(
      await db.sql<{ version: number }>('SELECT version FROM kernel.schema_migrations'),
    ).toEqual([{ version: 1 }]);
  });

  it('applies contract-phase files only with the matching decision (S02-DR-059)', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir({
      ...PROBE,
      '0003_kernel_contract.sql':
        '-- pos:contract-phase PRG-DEC-42\nALTER TABLE public.probe DROP COLUMN IF EXISTS tenant_id;\n',
    });
    const blocked = await migrateUp(optionsFor(db, dir)).catch((e: unknown) => e);
    expect(blocked).toBeInstanceOf(ContractPhaseBlockedError);
    expect(blocked).toMatchObject({ exitCode: 5 });
    await expect(
      migrateUp({ ...optionsFor(db, dir), allowContractPhase: 'PRG-DEC-41' }),
    ).rejects.toBeInstanceOf(ContractPhaseBlockedError);
    expect(await migrateUp({ ...optionsFor(db, dir), allowContractPhase: 'PRG-DEC-42' })).toEqual([
      '0003_kernel_contract',
    ]);
  });

  it('runs no-transaction files statement by statement', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir({
      ...PROBE,
      '0003_kernel_index.sql':
        '-- pos:no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS probe_tenant_idx ON public.probe (tenant_id);\n',
    });
    expect(await migrateUp(optionsFor(db, dir))).toContain('0003_kernel_index');
    expect(await db.sql("SELECT to_regclass('public.probe_tenant_idx') IS NOT NULL AS ok")).toEqual(
      [{ ok: true }],
    );
  });

  it('refuses to record a no-transaction file that left an invalid index (E-22)', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir({
      ...PROBE,
      '0003_kernel_dupes.sql': "INSERT INTO public.probe VALUES (1, 'x'), (2, 'x');\n",
      '0004_kernel_unique.sql':
        '-- pos:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS probe_tenant_uq ON public.probe (tenant_id);\n',
    });
    await expect(migrateUp(optionsFor(db, dir))).rejects.toMatchObject({
      message: '0004_kernel_unique failed: statement failed outside a transaction',
    });
    // The re-run skips the existing (invalid) index, so the check must catch it.
    await expect(migrateUp(optionsFor(db, dir))).rejects.toThrow(
      /invalid indexes remain .*public\.probe_tenant_uq/,
    );
    const [last] = await db.sql<{ v: number }>(
      'SELECT max(version) AS v FROM kernel.schema_migrations',
    );
    expect(last?.v).toBe(3);
  });

  it('runs the after-migrations step while holding the lock', async () => {
    const db = await freshDatabase();
    let lockHeld: unknown;
    await migrateUp({
      ...optionsFor(db, migrationsDir()),
      afterMigrations: async () => {
        const [row] = await db.sql<{ held: boolean }>(
          "SELECT count(*) > 0 AS held FROM pg_locks WHERE locktype = 'advisory' AND granted",
        );
        lockHeld = row?.held;
      },
    });
    expect(lockHeld).toBe(true);
  });
});

describe('migrationStatus and verifyMigrations', () => {
  it('report pending before and equal checksums after applying', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir(PROBE);
    const connection = { connectionString: db.url('pos_migrator'), dir };
    expect((await migrationStatus(connection)).map((e) => e.state)).toEqual(['pending', 'pending']);
    await migrateUp(optionsFor(db, dir));
    const verified = await verifyMigrations(connection);
    expect(verified.ok).toBe(true);
    expect(verified.entries.map((e) => [e.name, e.state])).toEqual([
      ['0001_kernel_bootstrap', 'applied'],
      ['0002_kernel_probe', 'applied'],
    ]);
  });

  it('flag drifted files and rows unknown to this build', async () => {
    const db = await freshDatabase();
    const dir = migrationsDir(PROBE);
    await migrateUp(
      optionsFor(db, migrationsDir({ ...PROBE, '0003_kernel_newer.sql': 'SELECT 1;' })),
    );
    writeFileSync(join(dir, '0002_kernel_probe.sql'), 'SELECT 2;\n');
    const verified = await verifyMigrations({ connectionString: db.url('pos_migrator'), dir });
    expect(verified.ok).toBe(false);
    expect(verified.entries.map((e) => [e.version, e.state])).toEqual([
      [1, 'applied'],
      [2, 'drifted'],
      [3, 'missing-file'],
    ]);
  });
});
