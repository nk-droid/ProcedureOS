import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Logger, runMigrations } from 'graphile-worker';
import pg from 'pg';

/**
 * SPK-04 harness (T02-029): PostgreSQL 16 via Testcontainers (or SPK04_ADMIN_URL), the S02 role
 * bootstrap, Graphile Worker schema installed as pos_migrator, and an observation recorder whose
 * output is the offline evidence for docs/ADR/spikes/SPK-04-graphile-worker.md.
 */
export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
export const PG_IMAGE =
  'postgres:16-alpine@sha256:a0aa83bb6b608d6d3471e79745b6be0fd25f09d1ae6a2ad87bb4b0074816ffbf';
const PASSWORDS = {
  pos_migrator: 'spk04_migrator',
  pos_app: 'spk04_app',
  pos_kernel: 'spk04_kernel',
} as const;
export type Role = keyof typeof PASSWORDS;

/**
 * Testcontainers needs DOCKER_HOST when the active Docker context is not /var/run/docker.sock
 * (e.g. Colima, Rancher Desktop). Ryuk then mounts the in-VM socket path.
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

export const silentLogger = new Logger(() => () => undefined);

export type Observation = {
  q: string;
  question: string;
  outcome: 'CONFIRMED' | 'CONTRADICTED' | 'PARTIAL' | 'UNRESOLVED';
  observed: Record<string, unknown>;
};

export class Spk04Env {
  readonly observations: Observation[] = [];
  private container: StartedPostgreSqlContainer | null = null;
  private adminUrl = '';
  private readonly pools: pg.Pool[] = [];

  async start(): Promise<void> {
    const external = process.env['SPK04_ADMIN_URL'];
    if (external !== undefined && external !== '') {
      this.adminUrl = external;
    } else {
      configureDockerHost();
      this.container = await new PostgreSqlContainer(PG_IMAGE)
        .withDatabase('procedureos')
        .withUsername('postgres')
        .withPassword('postgres-spk04')
        .start();
      this.adminUrl = this.container.getConnectionUri();
    }
    const admin = new pg.Client({ connectionString: this.adminUrl });
    await admin.connect();
    await admin.query(
      readFileSync(join(repoRoot, 'apps/control-plane/db/bootstrap-roles.sql'), 'utf8'),
    );
    for (const [role, password] of Object.entries(PASSWORDS)) {
      await admin.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
    }
    await admin.query('GRANT CREATE ON DATABASE procedureos TO pos_migrator');
    await admin.end();
    // Install the Graphile Worker schema as the migrator (S02-DR-058 runner step).
    await runMigrations({ connectionString: this.url('pos_migrator'), logger: silentLogger });
  }

  url(role: Role | 'postgres'): string {
    if (role === 'postgres') return this.adminUrl;
    const u = new URL(this.adminUrl);
    u.username = role;
    u.password = PASSWORDS[role];
    return u.toString();
  }

  pool(role: Role | 'postgres', applicationName?: string): pg.Pool {
    const p = new pg.Pool({
      connectionString: this.url(role),
      max: 10,
      ...(applicationName === undefined ? {} : { application_name: applicationName }),
    });
    this.pools.push(p);
    return p;
  }

  /** Close one pool early (runners stopped mid-suite) so the suite stays under max_connections. */
  async releasePool(p: pg.Pool): Promise<void> {
    const i = this.pools.indexOf(p);
    if (i >= 0) this.pools.splice(i, 1);
    await p.end();
  }

  async sql<T extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    params: unknown[] = [],
    role: Role | 'postgres' = 'postgres',
  ): Promise<T[]> {
    const client = new pg.Client({ connectionString: this.url(role) });
    await client.connect();
    try {
      return (await client.query<T>(text, params)).rows;
    } finally {
      await client.end();
    }
  }

  record(o: Observation): void {
    this.observations.push(o);
  }

  async stop(): Promise<void> {
    await Promise.all(this.pools.map((p) => p.end().catch(() => undefined)));
    const versionRows = await this.sql<{ v: string }>(
      'select max(id)::text as v from graphile_worker.migrations',
    ).catch(() => [{ v: 'unknown' }]);
    const evidenceDir = join(repoRoot, 'docs/ADR/spikes/evidence/SPK-04');
    mkdirSync(evidenceDir, { recursive: true });
    const pkg = JSON.parse(
      readFileSync(
        join(repoRoot, 'packages/kernel/node_modules/graphile-worker/package.json'),
        'utf8',
      ),
    ) as { version: string };
    writeFileSync(
      join(
        evidenceDir,
        `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-qall-offline-observations.json`,
      ),
      `${JSON.stringify(
        {
          spike: 'SPK-04',
          label: 'OFFLINE_FIXTURE',
          environment: {
            postgres: PG_IMAGE,
            graphileWorker: pkg.version,
            graphileWorkerSchemaMigration: versionRows[0]?.v ?? 'unknown',
            node: process.version,
            hosting:
              'local Docker (Testcontainers); reference hosting (ECS) repeat pending with S22',
          },
          runAt: new Date().toISOString(),
          observations: [...this.observations].sort((a, b) => a.q.localeCompare(b.q)),
        },
        null,
        2,
      )}\n`,
    );
    await this.container?.stop();
  }
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

export async function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== null && v !== false) return v;
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${String(timeoutMs)} ms`);
    await sleep(intervalMs);
  }
}
