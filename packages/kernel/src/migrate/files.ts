import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Migration files (S01-DR-061, S02-DR-058/059): `NNNN_<module>_<desc>.sql`, numbered contiguously
 * from 0001. Checksums cover the exact file bytes.
 */
export const MIGRATION_FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

const NO_TRANSACTION = /^--\s*pos:no-transaction\s*$/;
const CONTRACT_PHASE = /^--\s*pos:contract-phase\s+(PRG-DEC-\d{2,})\s*$/;

export type MigrationFile = {
  readonly version: number;
  /** File name without `.sql`, e.g. `0001_kernel_bootstrap`. */
  readonly name: string;
  readonly sql: string;
  /** `sha256:<hex>` of the file bytes. */
  readonly checksum: string;
  /** False when the header carries `-- pos:no-transaction`. */
  readonly transactional: boolean;
  /** Decision ID from `-- pos:contract-phase PRG-DEC-nn`, if any. */
  readonly contractPhase: string | undefined;
};

export class MigrationFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationFileError';
  }
}

export function checksumOf(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function parseMigration(fileName: string, bytes: Uint8Array): MigrationFile {
  const match = MIGRATION_FILE_PATTERN.exec(fileName);
  if (match === null) {
    throw new MigrationFileError(`${fileName}: name must match NNNN_<module>_<desc>.sql`);
  }
  const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const lines = sql.split(/\r?\n/).map((l) => l.trim());
  const firstCode = lines.findIndex((l) => l !== '' && !l.startsWith('--'));
  const header = firstCode === -1 ? lines : lines.slice(0, firstCode);
  const phases = new Set(
    lines.flatMap((l) => {
      const phase = CONTRACT_PHASE.exec(l)?.[1];
      return phase === undefined ? [] : [phase];
    }),
  );
  if (phases.size > 1) {
    throw new MigrationFileError(`${fileName}: more than one contract-phase decision`);
  }
  return {
    version: Number(match[1]),
    name: fileName.slice(0, -'.sql'.length),
    sql,
    checksum: checksumOf(bytes),
    transactional: !header.some((l) => NO_TRANSACTION.test(l)),
    contractPhase: [...phases][0],
  };
}

/** Reads every migration in `dir`, ordered, rejecting gaps, duplicates and stray `.sql` files. */
export function readMigrations(dir: string): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const migrations = files.map((f) => parseMigration(f, readFileSync(join(dir, f))));
  migrations.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new MigrationFileError(
        `migration sequence has a gap or duplicate at ${String(i + 1).padStart(4, '0')}`,
      );
    }
  });
  return migrations;
}
