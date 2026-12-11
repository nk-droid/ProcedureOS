import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/load.js';
import { migrationConnection } from './connection.js';

describe('migrationConnection', () => {
  it('builds the migrator connection from configuration', () => {
    const config = loadConfig(
      'migrate',
      {
        POS_ENV: 'local',
        TELEMETRY_PSEUDONYM_SALT: Buffer.alloc(32, 1).toString('base64'),
        DATABASE_URL_MIGRATOR: 'postgres://pos_migrator:pw@db:5432/procedureos?sslmode=disable',
        DB_SSL_MODE: 'require',
      },
      { hostname: 'runner-1' },
    );
    expect(migrationConnection(config)).toEqual({
      connectionString: 'postgres://pos_migrator:pw@db:5432/procedureos',
      ssl: { rejectUnauthorized: false },
      applicationName: 'pos-migrate-runner-1',
    });
  });
});
