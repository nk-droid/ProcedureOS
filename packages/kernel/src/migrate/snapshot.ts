import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Normalizes `pg_dump --schema-only` output for the `ci / migrations` schema diff (S02-DR-058,
 * S01-DR-028): drops comments (server and tool versions), session `SET`s, the search_path reset
 * and the per-run `\restrict` keys, and collapses blank lines. Owners, grants, policies and
 * `COMMENT ON` statements stay: they are part of the security model under review.
 */
export function normalizeSchemaDump(dump: string): string {
  const kept: string[] = [];
  for (const raw of dump.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (
      line.startsWith('--') ||
      line.startsWith('SET ') ||
      line.startsWith('\\restrict') ||
      line.startsWith('\\unrestrict') ||
      line === "SELECT pg_catalog.set_config('search_path', '', false);"
    ) {
      continue;
    }
    if (line === '' && (kept.length === 0 || kept.at(-1) === '')) continue;
    kept.push(line);
  }
  while (kept.at(-1) === '') kept.pop();
  return `${kept.join('\n')}\n`;
}

export type DumpSchemaOptions = {
  readonly connectionString: string;
  /** `pg_dump` executable; must be at least the server's major version. */
  readonly pgDump?: string;
  /** libpq `sslmode` for pg_dump. */
  readonly sslMode?: string;
};

/** Runs `pg_dump --schema-only` with the password passed through the environment, not argv. */
export async function dumpSchema(options: DumpSchemaOptions): Promise<string> {
  const url = new URL(options.connectionString);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const { stdout } = await run(
    options.pgDump ?? 'pg_dump',
    ['--schema-only', '--dbname', url.toString()],
    {
      env: {
        ...process.env,
        PGPASSWORD: password,
        ...(options.sslMode === undefined ? {} : { PGSSLMODE: options.sslMode }),
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return normalizeSchemaDump(stdout);
}
