import { Logger, runMigrations } from 'graphile-worker';
import pg from 'pg';
import { MigrationError } from './runner.js';
import type { MigrationConnection, MigrationLog } from './runner.js';

export const GRAPHILE_SCHEMA = 'graphile_worker';
export const GRAPHILE_OWNER = 'pos_kernel';

const silent = new Logger(() => () => undefined);

/**
 * Installs or upgrades the Graphile Worker schema (S02-DR-058 runner step). Graphile enables RLS
 * without policies on its private tables, so only the owner can use them (SPK-04 Q04): the
 * migrator creates the schema for `pos_kernel` and runs Graphile's migrations as `pos_kernel`
 * through `SET ROLE`, which bootstrap-roles.sql permits without inheritance. How `pos_app`
 * enqueues is PRG-DEC-01 and not part of this step.
 */
export async function installGraphileWorker(
  connection: MigrationConnection,
  log: MigrationLog = () => undefined,
): Promise<void> {
  const base = {
    connectionString: connection.connectionString,
    ssl: connection.ssl ?? false,
    application_name: connection.applicationName ?? 'pos-migrate',
  };
  const admin = new pg.Client(base);
  await admin.connect();
  try {
    await admin.query(
      `CREATE SCHEMA IF NOT EXISTS ${GRAPHILE_SCHEMA} AUTHORIZATION ${GRAPHILE_OWNER}`,
    );
    // Graphile's own bootstrap starts with `create schema if not exists`, which PostgreSQL checks
    // against the database CREATE privilege even when the schema exists. pos_kernel lacks that
    // privilege, so the migrator creates Graphile's bootstrap table as pos_kernel instead (mirrors
    // installSchema in graphile-worker 0.18 migrate.js); Graphile then only runs its migrations.
    await admin.query(
      `SET ROLE ${GRAPHILE_OWNER};
       CREATE TABLE IF NOT EXISTS ${GRAPHILE_SCHEMA}.migrations (
         id int PRIMARY KEY, ts timestamptz DEFAULT now() NOT NULL);
       ALTER TABLE ${GRAPHILE_SCHEMA}.migrations
         ADD COLUMN IF NOT EXISTS breaking boolean NOT NULL DEFAULT false;
       RESET ROLE;`,
    );

    const pool = new pg.Pool({ ...base, max: 1 });
    pool.on('error', () => undefined);
    pool.on('connect', (client) => {
      client.query(`SET ROLE ${GRAPHILE_OWNER}`).catch(() => undefined);
    });
    try {
      await runMigrations({ pgPool: pool, logger: silent });
    } finally {
      await pool.end();
    }

    const foreign = await admin.query<{ name: string; owner: string }>(
      `SELECT format('%I', c.relname) AS name, c.relowner::regrole::text AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relowner <> $2::regrole
       UNION ALL
       SELECT format('%s()', p.proname), p.proowner::regrole::text
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = $1 AND p.proowner <> $2::regrole`,
      [GRAPHILE_SCHEMA, GRAPHILE_OWNER],
    );
    if (foreign.rows.length > 0) {
      throw new MigrationError(
        `${GRAPHILE_SCHEMA} objects not owned by ${GRAPHILE_OWNER}: ${foreign.rows.map((r) => r.name).join(', ')}`,
        1,
      );
    }
    await admin.query(`SET ROLE ${GRAPHILE_OWNER}`);
    const version = await admin.query<{ id: number | null }>(
      `SELECT max(id) AS id FROM ${GRAPHILE_SCHEMA}.migrations`,
    );
    await admin.query('RESET ROLE');
    log('migrate.graphile_worker', { schemaVersion: version.rows[0]?.id ?? null });
  } finally {
    await admin.end();
  }
}
