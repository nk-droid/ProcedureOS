import { performance } from 'node:perf_hooks';
import type { ConnectionOptions } from 'node:tls';
import pg from 'pg';
import { readMigrations } from './files.js';
import type { MigrationFile } from './files.js';
import { splitSqlStatements } from './split.js';

/**
 * Forward-only migration runner (S02-DR-058/059, S01-DR-061). One runner at a time holds the
 * session advisory lock; applied files are checksum-verified before anything new runs; each file
 * runs in its own transaction unless headed `-- pos:no-transaction`.
 */
export const MIGRATION_LOCK_KEY = '7253110001';
export const DEFAULT_LOCK_WAIT_MS = 300_000;

export class MigrationError extends Error {
  /** Process exit code for the CLI. */
  readonly exitCode: number;

  constructor(message: string, exitCode: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MigrationError';
    this.exitCode = exitCode;
  }
}

/** An applied file changed on disk (S02-AC-023): exit 3. */
export class ChecksumDriftError extends MigrationError {
  readonly drifted: readonly string[];

  constructor(drifted: readonly string[]) {
    super(`applied migrations changed on disk: ${drifted.join(', ')}`, 3);
    this.name = 'ChecksumDriftError';
    this.drifted = drifted;
  }
}

/** Another runner held the lock for longer than the wait limit: exit 4. */
export class MigrationLockTimeoutError extends MigrationError {
  constructor(waitMs: number) {
    super(`another migration runner held the lock for more than ${String(waitMs)} ms`, 4);
    this.name = 'MigrationLockTimeoutError';
  }
}

/** A contract-phase file is pending without its `POS_ALLOW_CONTRACT_PHASE` decision: exit 5. */
export class ContractPhaseBlockedError extends MigrationError {
  constructor(file: MigrationFile) {
    super(
      `${file.name} is a contract-phase migration; set POS_ALLOW_CONTRACT_PHASE=${String(file.contractPhase)} to apply it`,
      5,
    );
    this.name = 'ContractPhaseBlockedError';
  }
}

/** A migration failed and was rolled back (or, without a transaction, stopped): exit 1. */
export class MigrationFailedError extends MigrationError {
  constructor(file: MigrationFile, cause: unknown, detail?: string) {
    super(`${file.name} failed${detail === undefined ? '' : `: ${detail}`}`, 1, { cause });
    this.name = 'MigrationFailedError';
  }
}

export type MigrationLog = (event: string, fields?: Record<string, unknown>) => void;

export type MigrationConnection = {
  /** `pos_migrator` connection string without libpq TLS parameters. */
  readonly connectionString: string;
  readonly ssl?: false | ConnectionOptions;
  readonly applicationName?: string;
};

export type MigrationRunnerOptions = MigrationConnection & {
  readonly dir: string;
  /** CI run or operator recorded in the ledger. */
  readonly appliedBy: string;
  readonly buildVersion: string;
  readonly allowContractPhase?: string | undefined;
  /** How long to wait for another runner; default 5 minutes. */
  readonly lockWaitMs?: number;
  /** Runs after the files while the lock is still held (e.g. the Graphile Worker schema). */
  readonly afterMigrations?: () => Promise<void>;
  readonly log?: MigrationLog;
};

export type MigrationState = 'applied' | 'pending' | 'drifted' | 'missing-file';

export type MigrationStatusEntry = {
  readonly version: number;
  readonly name: string;
  readonly state: MigrationState;
  readonly appliedAt?: Date;
};

type LedgerRow = { version: number; name: string; checksum: string; applied_at: Date };

const LEDGER_SQL = `
CREATE SCHEMA IF NOT EXISTS kernel;
CREATE TABLE IF NOT EXISTS kernel.schema_migrations (
  version integer PRIMARY KEY CHECK (version > 0),
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^sha256:[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now(),
  applied_by text NOT NULL,
  execution_ms integer NOT NULL CHECK (execution_ms >= 0),
  build_version text NOT NULL
);
GRANT USAGE ON SCHEMA kernel TO pos_app, pos_kernel;
GRANT SELECT ON kernel.schema_migrations TO pos_app, pos_kernel;
`;

/** Applies pending migrations; returns the names applied (empty when up to date). */
export async function migrateUp(options: MigrationRunnerOptions): Promise<string[]> {
  const files = readMigrations(options.dir);
  const log = options.log ?? (() => undefined);
  return withSession(options, async (client) => {
    const waitMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
    await acquireLock(client, waitMs);
    log('migrate.lock_acquired');
    await client.query("SET lock_timeout = '5s'; SET statement_timeout = '5min'");
    await client.query(LEDGER_SQL);

    const entries = statusOf(files, await ledger(client));
    const drifted = entries.filter((e) => e.state === 'drifted');
    if (drifted.length > 0) throw new ChecksumDriftError(drifted.map((e) => e.name));
    // Rows newer than this build's files: an older build after a newer one migrated (expand/contract).
    const ahead = entries.filter((e) => e.state === 'missing-file');
    if (ahead.length > 0) log('migrate.database_ahead', { versions: ahead.map((e) => e.version) });

    const applied: string[] = [];
    for (const file of files) {
      if (entries.find((e) => e.version === file.version)?.state !== 'pending') continue;
      if (file.contractPhase !== undefined && file.contractPhase !== options.allowContractPhase) {
        throw new ContractPhaseBlockedError(file);
      }
      const ms = await apply(client, file, options);
      log('migrate.applied', { version: file.version, name: file.name, executionMs: ms });
      applied.push(file.name);
    }
    if (applied.length === 0) log('migrate.up_to_date', { head: files.at(-1)?.name });
    await options.afterMigrations?.();
    return applied;
  });
}

/** Every known migration with its state; works before the ledger exists. */
export async function migrationStatus(
  options: MigrationConnection & { readonly dir: string },
): Promise<MigrationStatusEntry[]> {
  const files = readMigrations(options.dir);
  return withSession(options, async (client) => statusOf(files, await ledger(client)));
}

/** Checksums of applied files against disk: ok when nothing drifted or went missing. */
export async function verifyMigrations(
  options: MigrationConnection & { readonly dir: string },
): Promise<{ ok: boolean; entries: MigrationStatusEntry[] }> {
  const entries = await migrationStatus(options);
  return {
    ok: entries.every((e) => e.state === 'applied' || e.state === 'pending'),
    entries,
  };
}

function statusOf(files: readonly MigrationFile[], rows: readonly LedgerRow[]) {
  const byVersion = new Map(rows.map((r) => [r.version, r]));
  const entries: MigrationStatusEntry[] = files.map((file) => {
    const row = byVersion.get(file.version);
    if (row === undefined) return { version: file.version, name: file.name, state: 'pending' };
    const same = row.checksum === file.checksum && row.name === file.name;
    return {
      version: file.version,
      name: file.name,
      state: same ? 'applied' : 'drifted',
      appliedAt: row.applied_at,
    };
  });
  for (const row of rows) {
    if (row.version > files.length) {
      entries.push({
        version: row.version,
        name: row.name,
        state: 'missing-file',
        appliedAt: row.applied_at,
      });
    }
  }
  return entries;
}

async function withSession<T>(
  options: MigrationConnection,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    connectionString: options.connectionString,
    ssl: options.ssl ?? false,
    application_name: options.applicationName ?? 'pos-migrate',
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function acquireLock(client: pg.Client, waitMs: number): Promise<void> {
  await client.query("SELECT set_config('lock_timeout', $1, false)", [String(waitMs)]);
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  } catch (error) {
    if (pgCode(error) === '55P03') throw new MigrationLockTimeoutError(waitMs);
    throw error;
  }
}

async function ledger(client: pg.Client): Promise<LedgerRow[]> {
  const exists = await client.query<{ found: boolean }>(
    "SELECT to_regclass('kernel.schema_migrations') IS NOT NULL AS found",
  );
  if (exists.rows[0]?.found !== true) return [];
  const result = await client.query<LedgerRow>(
    'SELECT version, name, checksum, applied_at FROM kernel.schema_migrations ORDER BY version',
  );
  return result.rows;
}

async function apply(
  client: pg.Client,
  file: MigrationFile,
  options: MigrationRunnerOptions,
): Promise<number> {
  const started = performance.now();
  const record = async () => {
    const ms = Math.round(performance.now() - started);
    await client.query(
      `INSERT INTO kernel.schema_migrations
         (version, name, checksum, applied_by, execution_ms, build_version)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [file.version, file.name, file.checksum, options.appliedBy, ms, options.buildVersion],
    );
    return ms;
  };

  if (!file.transactional) {
    try {
      for (const statement of splitSqlStatements(file.sql)) await client.query(statement);
    } catch (cause) {
      throw new MigrationFailedError(file, cause, 'statement failed outside a transaction');
    }
    const invalid = await invalidIndexes(client);
    if (invalid.length > 0) {
      throw new MigrationFailedError(
        file,
        undefined,
        `invalid indexes remain (drop them CONCURRENTLY and re-run): ${invalid.join(', ')}`,
      );
    }
    return record();
  }

  await client.query('BEGIN');
  try {
    await client.query(file.sql);
    const ms = await record();
    await client.query('COMMIT');
    return ms;
  } catch (cause) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw new MigrationFailedError(file, cause);
  }
}

/** Indexes left invalid by a failed `CREATE INDEX CONCURRENTLY` (E-22). */
async function invalidIndexes(client: pg.Client): Promise<string[]> {
  const result = await client.query<{ name: string }>(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT i.indisvalid AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1`,
  );
  return result.rows.map((r) => r.name);
}

function pgCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}
