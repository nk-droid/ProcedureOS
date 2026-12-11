import { readFileSync } from 'node:fs';
import type { MigrateConfig } from '../config/schema.js';
import { sslOptions, stripSslParams } from '../db/pools.js';
import type { MigrationConnection } from './runner.js';

/** The `pos_migrator` connection for a validated `migrate` configuration (S02-DR-050 TLS rules). */
export function migrationConnection(config: MigrateConfig): MigrationConnection {
  const ca =
    config.DB_CA_CERT_PATH === undefined ? undefined : readFileSync(config.DB_CA_CERT_PATH, 'utf8');
  return {
    connectionString: stripSslParams(config.DATABASE_URL_MIGRATOR.reveal()),
    ssl: sslOptions(config.DB_SSL_MODE, ca),
    applicationName: `pos-migrate-${config.POS_INSTANCE_ID}`.slice(0, 63),
  };
}
