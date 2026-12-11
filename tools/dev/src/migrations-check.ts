import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { nextMigrationNumber } from './gen.js';
import { isMain, repoRoot } from './lib/fs.js';

/**
 * `pnpm db:check` — the offline part of `ci / migrations` (S01-DR-028): (g) migration files are
 * numbered `NNNN_<module>_<desc>.sql`, contiguous from 0001, with no duplicates. Apply-twice and
 * checksum verification (b, c) run in `pnpm test:integration` against the IF-04 runner; SQL lint
 * and the schema snapshot diff (d–f) are not wired yet, so this prints MIGRATION_CI_PENDING_S02.
 */
export function checkMigrationFiles(files: string[]): string[] {
  const errors: string[] = [];
  const sql = files.filter((f) => f.endsWith('.sql'));
  for (const f of sql) {
    if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(f))
      errors.push(`${f}: name must match NNNN_<module>_<desc>.sql`);
  }
  try {
    nextMigrationNumber(sql);
  } catch (e) {
    errors.push((e as Error).message);
  }
  return errors;
}

function main(): number {
  const dir = join(repoRoot, 'apps/control-plane/migrations');
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const errors = checkMigrationFiles(files);
  for (const e of errors) console.log(`ERROR ${e}`);
  console.log(
    `db:check: ${String(files.filter((f) => f.endsWith('.sql')).length)} migration file(s), ${String(errors.length)} error(s)`,
  );
  console.log(
    'MIGRATION_CI_PENDING_S02: SQL lint and schema snapshot diff are not in ci / migrations yet',
  );
  return errors.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main());
