import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Secret } from '../config/secret.js';
import { Database } from '../db/tx.js';
import { installGraphileWorker } from '../migrate/graphile.js';
import { migrateUp } from '../migrate/runner.js';
import { repoRoot, startTestPostgres } from './postgres.js';
import type { TestPostgres } from './postgres.js';

/**
 * Migrated databases for integration tests (T02-011). The first call in a test file starts
 * PostgreSQL 16 and migrates a template database once (the real migrations, Graphile Worker, then
 * `setupSql`); every `createTestDatabase` and `reset` is a fast copy of that template.
 */
export type TestDatabaseOptions = {
  /** Default: `apps/control-plane/migrations`. */
  readonly migrationsDir?: string;
  /** Extra scripts run as `pos_migrator` on the template after the migrations. */
  readonly setupSql?: readonly string[];
};

export interface TestDatabase {
  /** This database: role URLs, `sql()` as any role. */
  readonly postgres: TestPostgres;
  /** Kernel `Database` on `pos_app` and `pos_kernel`; replaced by `reset()`. */
  readonly db: Database;
  /** Drops this database and copies the template again. */
  reset(): Promise<void>;
  /** Ends the pools and drops the database; the last one in a file also stops the server. */
  stop(): Promise<void>;
}

type Server = {
  readonly postgres: TestPostgres;
  readonly templates: Map<string, Promise<string>>;
  users: number;
};

let server: Promise<Server> | undefined;
let databases = 0;

async function acquireServer(): Promise<Server> {
  server ??= startTestPostgres().then((postgres) => ({ postgres, templates: new Map(), users: 0 }));
  const acquired = await server;
  acquired.users += 1;
  return acquired;
}

async function releaseServer(released: Server): Promise<void> {
  released.users -= 1;
  if (released.users > 0) return;
  server = undefined;
  await released.postgres.stop();
}

async function buildTemplate(
  postgres: TestPostgres,
  name: string,
  options: TestDatabaseOptions,
): Promise<string> {
  const template = await postgres.createDatabase(name);
  const connection = { connectionString: template.url('pos_migrator') };
  await migrateUp({
    ...connection,
    dir: options.migrationsDir ?? join(repoRoot(), 'apps/control-plane/migrations'),
    appliedBy: 'test-kit',
    buildVersion: '0.0.0-test',
    afterMigrations: () => installGraphileWorker(connection, () => undefined),
  });
  for (const script of options.setupSql ?? []) await template.sql(script, [], 'pos_migrator');
  return name;
}

function templateFor(shared: Server, options: TestDatabaseOptions): Promise<string> {
  const key = JSON.stringify([options.migrationsDir ?? null, options.setupSql ?? []]);
  let template = shared.templates.get(key);
  if (template === undefined) {
    const name = `pos_tpl_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
    template = buildTemplate(shared.postgres, name, options);
    shared.templates.set(key, template);
  }
  return template;
}

/** Copies the template, waiting out backends that are still closing on it (`55006`). */
async function cloneTemplate(postgres: TestPostgres, name: string, template: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await postgres.createDatabase(name, { template });
    } catch (error) {
      const inUse = (error as { code?: unknown }).code === '55006';
      if (!inUse || attempt >= 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

function kernelDatabase(postgres: TestPostgres): Database {
  return new Database({
    POS_ROLE: 'api',
    POS_INSTANCE_ID: 'test-kit',
    DATABASE_URL_APP: new Secret(postgres.url('pos_app')),
    DATABASE_URL_KERNEL: new Secret(postgres.url('pos_kernel')),
    DB_POOL_APP_MAX: 4,
    DB_POOL_KERNEL_MAX: 2,
    DB_SSL_MODE: 'disable',
  });
}

export async function createTestDatabase(options: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const shared = await acquireServer();
  try {
    const template = await templateFor(shared, options);
    databases += 1;
    const name = `pos_test_${String(process.pid)}_${String(databases)}`;
    const clone = () => cloneTemplate(shared.postgres, name, template);
    let postgres = await clone();
    let db = kernelDatabase(postgres);
    return {
      get postgres() {
        return postgres;
      },
      get db() {
        return db;
      },
      async reset() {
        await db.end();
        await postgres.stop();
        postgres = await clone();
        db = kernelDatabase(postgres);
      },
      async stop() {
        await db.end();
        await postgres.stop();
        await releaseServer(shared);
      },
    };
  } catch (error) {
    await releaseServer(shared);
    throw error;
  }
}
