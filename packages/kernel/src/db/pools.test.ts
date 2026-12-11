import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.js';
import { listenerOptions, poolOptions, sslOptions, stripSslParams } from './pools.js';
import type { PoolsConfig } from './pools.js';

const config: PoolsConfig = {
  POS_ROLE: 'api',
  POS_INSTANCE_ID: 'host-1',
  DATABASE_URL_APP: new Secret('postgres://pos_app:pw@db:5432/procedureos?sslmode=disable'),
  DATABASE_URL_KERNEL: new Secret('postgres://pos_kernel:pw@db:5432/procedureos'),
  DB_POOL_APP_MAX: 10,
  DB_POOL_KERNEL_MAX: 4,
  DB_SSL_MODE: 'verify-full',
};

describe('poolOptions', () => {
  it('sizes, names and bounds each pool (S02-DR-050)', () => {
    expect(poolOptions('app', config)).toMatchObject({
      max: 10,
      application_name: 'pos-api-host-1',
      connectionTimeoutMillis: 2_000,
      statement_timeout: 30_000,
      ssl: { rejectUnauthorized: true },
    });
    expect(poolOptions('kernel', config)).toMatchObject({
      max: 4,
      connectionString: 'postgres://pos_kernel:pw@db:5432/procedureos',
    });
  });

  it('never lets the URL downgrade TLS', () => {
    expect(poolOptions('app', config).connectionString).toBe(
      'postgres://pos_app:pw@db:5432/procedureos',
    );
    expect(
      stripSslParams('postgres://u@h/db?sslmode=disable&SSLROOTCERT=x&application_name=a'),
    ).toBe('postgres://u@h/db?application_name=a');
  });

  it('truncates application_name to the PostgreSQL identifier limit', () => {
    const long = poolOptions('app', { ...config, POS_INSTANCE_ID: 'x'.repeat(100) });
    expect(long.application_name).toHaveLength(63);
  });
});

describe('listenerOptions', () => {
  it('connects as the pool role with its TLS, named apart and kept alive (S02-DR-158)', () => {
    const options = listenerOptions('app', config, 'CA');
    expect(options).toMatchObject({
      connectionString: 'postgres://pos_app:pw@db:5432/procedureos',
      application_name: 'pos-api-host-1-listen',
      ssl: { rejectUnauthorized: true, ca: 'CA' },
      connectionTimeoutMillis: 5_000,
      keepAlive: true,
    });
    expect(options).not.toHaveProperty('max');
    expect(listenerOptions('kernel', config).connectionString).toBe(
      'postgres://pos_kernel:pw@db:5432/procedureos',
    );
  });

  it('keeps the suffix when the instance name is long', () => {
    const long = listenerOptions('app', { ...config, POS_INSTANCE_ID: 'x'.repeat(100) });
    expect(long.application_name).toHaveLength(63);
    expect(long.application_name?.endsWith('-listen')).toBe(true);
  });
});

describe('sslOptions', () => {
  it('maps libpq ssl modes', () => {
    expect(sslOptions('disable', undefined)).toBe(false);
    expect(sslOptions('require', 'CA')).toEqual({ rejectUnauthorized: false });
    expect(sslOptions('verify-full', 'CA')).toEqual({ rejectUnauthorized: true, ca: 'CA' });
    const verifyCa = sslOptions('verify-ca', 'CA');
    expect(verifyCa).toMatchObject({ rejectUnauthorized: true, ca: 'CA' });
    expect(verifyCa === false ? 'x' : verifyCa.checkServerIdentity?.('host', {} as never)).toBe(
      undefined,
    );
  });
});
