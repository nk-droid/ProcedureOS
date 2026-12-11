import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';

/**
 * PostgreSQL 16 for kernel and module integration tests (S02 design §2.3): a Testcontainers
 * instance, or the server at `POS_TEST_PG_ADMIN_URL`, with the production role bootstrap applied
 * and test-only passwords for the login roles.
 */
export const PG_IMAGE =
  'postgres:16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf';

export const LOGIN_ROLES = ['pos_migrator', 'pos_app', 'pos_kernel', 'pos_analytics_ro'] as const;
export type LoginRole = (typeof LOGIN_ROLES)[number];

const testPassword = (role: LoginRole) => `${role}_test`;

export type TestPostgres = {
  /** Superuser connection string. */
  readonly adminUrl: string;
  /** Database name. */
  readonly database: string;
  /** Connection string for a ProcedureOS login role. */
  url(role: LoginRole): string;
  /** Runs SQL on a fresh connection and returns the rows of the last statement. */
  sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    params?: readonly unknown[],
    role?: LoginRole | 'admin',
  ): Promise<T[]>;
  /**
   * Runs a command inside the PostgreSQL container (e.g. `pg_dump`, which may be missing on the
   * host) and returns stdout. Unavailable with `POS_TEST_PG_ADMIN_URL`.
   */
  exec(command: readonly string[]): Promise<string>;
  /**
   * A new database on the same server with the per-database bootstrap grants: empty, or a copy of
   * `options.template` (which must have no open connections).
   */
  createDatabase(name: string, options?: { readonly template?: string }): Promise<TestPostgres>;
  /** Stops the container, or drops a database made by `createDatabase`. */
  stop(): Promise<void>;
};

/** Repository root: the nearest ancestor with `pnpm-workspace.yaml`. */
export function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('repository root not found');
    dir = parent;
  }
  return dir;
}

export const BOOTSTRAP_ROLES_SQL = 'apps/control-plane/db/bootstrap-roles.sql';

export function readBootstrapRolesSql(): string {
  return readFileSync(join(repoRoot(), BOOTSTRAP_ROLES_SQL), 'utf8');
}

/**
 * Testcontainers needs `DOCKER_HOST` when the active Docker context is not
 * `/var/run/docker.sock` (Colima, Rancher Desktop); Ryuk then mounts the in-VM socket path.
 */
export function configureDockerHost(): void {
  if (process.env['DOCKER_HOST'] !== undefined) return;
  try {
    const host = execFileSync(
      'docker',
      ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
      { encoding: 'utf8' },
    ).trim();
    if (host.startsWith('unix://') && host !== 'unix:///var/run/docker.sock') {
      process.env['DOCKER_HOST'] = host;
      process.env['TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE'] ??= '/var/run/docker.sock';
    }
  } catch {
    // Fall back to Testcontainers' own discovery.
  }
}

export async function startTestPostgres(): Promise<TestPostgres> {
  let container: StartedPostgreSqlContainer | undefined;
  let adminUrl = process.env['POS_TEST_PG_ADMIN_URL'] ?? '';
  if (adminUrl === '') {
    configureDockerHost();
    container = await new PostgreSqlContainer(PG_IMAGE)
      .withDatabase('procedureos')
      .withUsername('postgres')
      .withPassword('postgres_test')
      .start();
    adminUrl = container.getConnectionUri();
  }
  const started = container;
  const exec = async (command: readonly string[]): Promise<string> => {
    if (started === undefined) throw new Error('exec needs a Testcontainers PostgreSQL');
    const result = await started.exec([...command]);
    if (result.exitCode !== 0) {
      throw new Error(
        `${command[0] ?? 'command'} exited ${String(result.exitCode)}: ${result.stderr}`,
      );
    }
    return result.stdout;
  };
  const server = handle(adminUrl, exec, async () => {
    await container?.stop();
  });
  await server.sql(readBootstrapRolesSql());
  for (const role of LOGIN_ROLES) {
    await server.sql(`ALTER ROLE ${role} PASSWORD '${testPassword(role)}'`);
  }
  return server;
}

const DATABASE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

function handle(
  adminUrl: string,
  exec: (command: readonly string[]) => Promise<string>,
  stop: () => Promise<void>,
): TestPostgres {
  const withDatabase = (base: string, database?: string) => {
    const u = new URL(base);
    if (database !== undefined) u.pathname = `/${database}`;
    return u;
  };

  const url = (role: LoginRole) => {
    const u = withDatabase(adminUrl);
    u.username = role;
    u.password = testPassword(role);
    return u.toString();
  };

  const sql = async <T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    params: readonly unknown[] = [],
    role: LoginRole | 'admin' = 'admin',
  ): Promise<T[]> => {
    const client = new pg.Client({ connectionString: role === 'admin' ? adminUrl : url(role) });
    await client.connect();
    try {
      // A multi-statement script yields one result per statement; return the last one's rows.
      const result: pg.QueryResult<T> | pg.QueryResult<T>[] = await client.query<T>(text, [
        ...params,
      ]);
      if (!Array.isArray(result)) return result.rows;
      const last: pg.QueryResult<T> | undefined = (result as pg.QueryResult<T>[]).at(-1);
      return last?.rows ?? [];
    } finally {
      await client.end();
    }
  };

  const createDatabase = async (
    name: string,
    options: { readonly template?: string } = {},
  ): Promise<TestPostgres> => {
    const { template } = options;
    for (const db of [name, template ?? name]) {
      if (!DATABASE_NAME.test(db)) throw new TypeError('database names are lower-case identifiers');
    }
    // Database-level grants are not copied from a template, so the bootstrap runs again below.
    await sql(`CREATE DATABASE ${name}${template === undefined ? '' : ` TEMPLATE ${template}`}`);
    const child = handle(withDatabase(adminUrl, name).toString(), exec, async () => {
      await sql(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    });
    await child.sql(readBootstrapRolesSql());
    return child;
  };

  const database = decodeURIComponent(new URL(adminUrl).pathname.slice(1));
  return { adminUrl, database, url, sql, exec, createDatabase, stop };
}
