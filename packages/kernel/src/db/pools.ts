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

export function poolOptions(name: PoolName, config: PoolsConfig, ca?: string): pg.PoolConfig {
  const app = name === 'app';
  return {
    connectionString: stripSslParams(
      (app ? config.DATABASE_URL_APP : config.DATABASE_URL_KERNEL).reveal(),
    ),
    max: app ? config.DB_POOL_APP_MAX : config.DB_POOL_KERNEL_MAX,
    application_name: `pos-${config.POS_ROLE}-${config.POS_INSTANCE_ID}`.slice(
      0,
      MAX_APPLICATION_NAME,
    ),
    ssl: sslOptions(config.DB_SSL_MODE, ca),
    connectionTimeoutMillis: POOL_ACQUIRE_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    statement_timeout: POOL_STATEMENT_TIMEOUT_MS,
  };
}

export function createPools(config: PoolsConfig, onError: PoolErrorHandler): Pools {
  const ca =
    config.DB_CA_CERT_PATH === undefined ? undefined : readFileSync(config.DB_CA_CERT_PATH, 'utf8');
  const pools: Pools = {
    app: new pg.Pool(poolOptions('app', config, ca)),
    kernel: new pg.Pool(poolOptions('kernel', config, ca)),
  };
  // An idle client losing its connection emits 'error'; unhandled, it would crash the process.
  pools.app.on('error', (error) => {
    onError('app', error);
  });
  pools.kernel.on('error', (error) => {
    onError('kernel', error);
  });
  return pools;
}
