import { readFileSync } from 'node:fs';
import type { ConnectionOptions } from 'node:tls';
import pg from 'pg';
import type { DbSslMode, PosRole } from '../config/schema.js';
import type { Secret } from '../config/secret.js';

/**
 * Connection pools (S02-DR-050). Internal to the kernel: the raw pools are never exported from
 * the package, so every query runs inside a transaction helper (S02-DR-051).
 */
export type PoolName = 'app' | 'kernel';

export type PoolsConfig = {
  readonly POS_ROLE: PosRole;
  readonly POS_INSTANCE_ID: string;
  readonly DATABASE_URL_APP: Secret;
  readonly DATABASE_URL_KERNEL: Secret;
  readonly DB_POOL_APP_MAX: number;
  readonly DB_POOL_KERNEL_MAX: number;
  readonly DB_SSL_MODE: DbSslMode;
  readonly DB_CA_CERT_PATH?: string | undefined;
};

/** How long a caller waits for a pooled connection before `DEPENDENCY_UNAVAILABLE`. */
export const POOL_ACQUIRE_TIMEOUT_MS = 2_000;

/** Session-level backstop; transactions set their own lower `statement_timeout`. */
export const POOL_STATEMENT_TIMEOUT_MS = 30_000;

const MAX_APPLICATION_NAME = 63;

export type Pools = { readonly app: pg.Pool; readonly kernel: pg.Pool };

export type PoolErrorHandler = (pool: PoolName, error: Error) => void;

/** TLS options for node-postgres per libpq `sslmode` semantics. */
export function sslOptions(mode: DbSslMode, ca: string | undefined): false | ConnectionOptions {
  switch (mode) {
    case 'disable':
      return false;
    case 'require':
      return { rejectUnauthorized: false };
    case 'verify-ca':
      return {
        rejectUnauthorized: true,
        checkServerIdentity: () => undefined,
        ...(ca === undefined ? {} : { ca }),
      };
    case 'verify-full':
      return { rejectUnauthorized: true, ...(ca === undefined ? {} : { ca }) };
  }
}

/**
 * Removes libpq TLS parameters from a connection string: node-postgres lets them override the
 * `ssl` option, so `?sslmode=disable` in a URL could otherwise downgrade the configured mode.
 */
export function stripSslParams(connectionString: string): string {
  const url = new URL(connectionString);
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith('ssl')) url.searchParams.delete(key);
  }
  return url.toString();
}

/** `pos-<role>-<instance>[suffix]`, within the PostgreSQL identifier limit. */
function applicationName(config: PoolsConfig, suffix = ''): string {
  const base = `pos-${config.POS_ROLE}-${config.POS_INSTANCE_ID}`;
  return base.slice(0, MAX_APPLICATION_NAME - suffix.length) + suffix;
}

function connectionString(name: PoolName, config: PoolsConfig): string {
  return stripSslParams(
    (name === 'app' ? config.DATABASE_URL_APP : config.DATABASE_URL_KERNEL).reveal(),
  );
}

export function poolOptions(name: PoolName, config: PoolsConfig, ca?: string): pg.PoolConfig {
  return {
    connectionString: connectionString(name, config),
    max: name === 'app' ? config.DB_POOL_APP_MAX : config.DB_POOL_KERNEL_MAX,
    application_name: applicationName(config),
    ssl: sslOptions(config.DB_SSL_MODE, ca),
    connectionTimeoutMillis: POOL_ACQUIRE_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
  };
}

/** How long opening a LISTEN connection may take. */
export const LISTEN_CONNECT_TIMEOUT_MS = 5_000;

/** Idle time before TCP keepalive probes start on a LISTEN connection. */
export const LISTEN_KEEPALIVE_DELAY_MS = 10_000;

/**
 * A LISTEN session outside the pools (S02-DR-158): notifications reach only the session that
 * listens, so it holds one connection for its lifetime, as the pool's role and with the pool's TLS.
 * TCP keepalive makes a silently dropped peer end the session instead of leaving it deaf.
 */
export function listenerOptions(name: PoolName, config: PoolsConfig, ca?: string): pg.ClientConfig {
  return {
    connectionString: connectionString(name, config),
    application_name: applicationName(config, '-listen'),
    ssl: sslOptions(config.DB_SSL_MODE, ca),
    connectionTimeoutMillis: LISTEN_CONNECT_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: LISTEN_KEEPALIVE_DELAY_MS,
    statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
  };
}

/** The CA bundle `DB_CA_CERT_PATH` names, read once per process database. */
export function readCaCert(config: PoolsConfig): string | undefined {
  return config.DB_CA_CERT_PATH === undefined
    ? undefined
    : readFileSync(config.DB_CA_CERT_PATH, 'utf8');
}

/** Prefix of every job runner's ID; the crash-recovery sweeper only touches locks it carries. */
export const RUNNER_ID_PREFIX = 'pos-worker-';

/**
 * A job runner's ID (S02-DR-093): `pos-worker-<instance>-<token>`, within the PostgreSQL
 * identifier limit. It is both the `application_name` of the runner's sessions and the
 * `locked_by` of the jobs it runs, so a lock whose ID has no session in `pg_stat_activity`
 * belongs to a dead process. The per-process `token` keeps a restarted process with the same
 * `POS_INSTANCE_ID` (a restarted container keeps its hostname) from vouching for its
 * predecessor's locks.
 */
export function runnerId(instanceId: string, token: string): string {
  const suffix = `-${token}`;
  return `${RUNNER_ID_PREFIX}${instanceId}`.slice(0, MAX_APPLICATION_NAME - suffix.length) + suffix;
}

/**
 * A separate `pos_kernel` pool with the kernel pool's settings, for the Graphile Worker runner
 * (owner of `graphile_worker`, PRG-DEC-01). Its `application_name` is the runner's ID (see
 * {@link runnerId}), which is how the crash-recovery sweeper recognizes live runners
 * (S02-DR-093); without one it is the kernel pool's `pos-<role>-<instance>`.
 */
export function createKernelPool(
  config: PoolsConfig,
  max: number,
  onError: (error: Error) => void,
  name?: string,
): pg.Pool {
  const pool = new pg.Pool({
    ...poolOptions('kernel', config, readCaCert(config)),
    ...(name === undefined ? {} : { application_name: name }),
    max,
  });
  // Idle and checked-out clients both report connection loss; neither may crash the process.
  pool.on('error', onError);
  pool.on('connect', (client) => {
    client.on('error', onError);
  });
  return pool;
}

/** A checked-out client's connection error rejects its query; the listener only keeps it handled. */
function ignoreCheckedOutError(): void {
  // Nothing to do: the transaction helper sees the error and discards the connection.
}

export function createPools(
  config: PoolsConfig,
  onError: PoolErrorHandler,
  ca: string | undefined = readCaCert(config),
): Pools {
  const pools: Pools = {
    app: new pg.Pool(poolOptions('app', config, ca)),
    kernel: new pg.Pool(poolOptions('kernel', config, ca)),
  };
  for (const name of ['app', 'kernel'] as const) {
    // An idle client losing its connection emits 'error'; unhandled, it would crash the process.
    pools[name].on('error', (error) => {
      onError(name, error);
    });
    // pg-pool stops listening while a client is checked out, so a connection dropped mid-transaction
    // would crash the process too. That error already reaches the caller through its query.
    pools[name].on('connect', (client) => {
      client.on('error', ignoreCheckedOutError);
    });
  }
  return pools;
}
