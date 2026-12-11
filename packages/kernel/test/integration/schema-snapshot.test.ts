import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installGraphileWorker } from '../../src/migrate/graphile.js';
import { migrateUp } from '../../src/migrate/runner.js';
import { normalizeSchemaDump } from '../../src/migrate/snapshot.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { TestPostgres } from '../../src/testing/postgres.js';

/** T02-009 step 4: normalized schema snapshot for the `ci / migrations` diff. */
let db: TestPostgres;

const dump = async () =>
  normalizeSchemaDump(
    await db.exec(['pg_dump', '--schema-only', '--username', 'postgres', '--dbname', db.database]),
  );

beforeAll(async () => {
  db = await startTestPostgres();
  const dir = mkdtempSync(join(tmpdir(), 'pos-migrate-'));
  copyFileSync(
    join(repoRoot(), 'apps/control-plane/migrations/0001_kernel_bootstrap.sql'),
    join(dir, '0001_kernel_bootstrap.sql'),
  );
  const connection = { connectionString: db.url('pos_migrator') };
  await migrateUp({
    ...connection,
    dir,
    appliedBy: 'vitest',
    buildVersion: '0.0.0-test',
    afterMigrations: () => installGraphileWorker(connection),
  });
});

afterAll(async () => {
  await db.stop();
});

describe('schema snapshot', () => {
  it('captures kernel objects, owners and grants without run-specific noise', async () => {
    const snapshot = await dump();
    expect(snapshot).toContain('CREATE SCHEMA kernel;');
    expect(snapshot).toContain('CREATE FUNCTION kernel.apply_insert_only(t regclass)');
    expect(snapshot).toContain('ALTER SCHEMA graphile_worker OWNER TO pos_kernel;');
    expect(snapshot).toContain('GRANT SELECT ON TABLE kernel.schema_migrations TO pos_app;');
    expect(snapshot).not.toMatch(/^(--|SET |\\restrict)/m);
  });

  it('is identical across dumps', async () => {
    expect(await dump()).toBe(await dump());
  });
});
