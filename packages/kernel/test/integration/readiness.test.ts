import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-014: readiness probes on the kernel `Database` (S02-DR-125). */
let tdb: TestDatabase;

const newestMigration = (): string => {
  const dir = fileURLToPath(new URL('../../../../apps/control-plane/migrations', import.meta.url));
  const stems = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.slice(0, -'.sql'.length))
    .sort();
  const last = stems.at(-1);
  if (last === undefined) throw new Error('no migrations');
  return last;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('Database readiness probes', () => {
  it('pings both pools', async () => {
    await expect(tdb.db.ping('app')).resolves.toBeUndefined();
    await expect(tdb.db.ping('kernel')).resolves.toBeUndefined();
  });

  it('reads the newest applied migration as the file stem', async () => {
    await expect(tdb.db.migrationHead()).resolves.toBe(newestMigration());
  });
});
