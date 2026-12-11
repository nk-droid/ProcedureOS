import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, repoRoot } from './lib/fs.js';
import { run } from './lib/proc.js';

/**
 * `pnpm dev:up | dev:down | dev:reset` (S01-DR-034/035). `reset` refuses to run unless
 * POS_ENV=local and every database URL that is set points at a local host.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'postgres']);
const DATABASE_URL_KEYS = ['DATABASE_URL_APP', 'DATABASE_URL_KERNEL', 'DATABASE_URL_MIGRATOR'];

export function resetAllowed(env: Record<string, string | undefined>): {
  ok: boolean;
  reason?: string;
} {
  if ((env['POS_ENV'] ?? 'local') !== 'local')
    return { ok: false, reason: `POS_ENV is "${env['POS_ENV'] ?? ''}", expected "local"` };
  for (const key of DATABASE_URL_KEYS) {
    const url = env[key];
    if (url === undefined || url === '') continue;
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return { ok: false, reason: `${key} is not a valid URL` };
    }
    if (!LOCAL_HOSTS.has(host)) return { ok: false, reason: `${key} host "${host}" is not local` };
  }
  return { ok: true };
}

/**
 * Role bootstrap for a recreated database, in order. Read from the working tree and piped to psql,
 * not read from the container's `/docker-entrypoint-initdb.d` mounts: a single-file bind mount
 * keeps the inode it started with, so after git rewrites a file the container sees the old one.
 */
const BOOTSTRAP_SQL = [
  'apps/control-plane/db/bootstrap-roles.sql',
  'tools/dev/compose/20-local-passwords.sql',
] as const;

function compose(args: string[]): boolean {
  return run('docker', ['compose', ...args], { inherit: true }).ok;
}

/** Runs one SQL file from the working tree against the `procedureos` database. */
function psqlFile(file: string): boolean {
  return run(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      'procedureos',
      '-f',
      '-',
    ],
    { inherit: true, input: readFileSync(join(repoRoot, file), 'utf8') },
  ).ok;
}

function psql(sql: string): boolean {
  return run(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-c',
      sql,
    ],
    {
      inherit: true,
    },
  ).ok;
}

function main(cmd: string | undefined): number {
  switch (cmd) {
    case 'up': {
      const started = Date.now();
      const ok =
        compose(['up', '-d', '--wait', '--wait-timeout', '90', 'postgres', 's3']) &&
        compose(['run', '--rm', 's3-init']);
      console.log(
        ok
          ? `dev:up: healthy in ${String(Math.round((Date.now() - started) / 1000))} s`
          : 'dev:up: FAILED (see output above)',
      );
      return ok ? 0 : 1;
    }
    case 'down':
      return compose(['down']) ? 0 : 1;
    case 'reset': {
      const allowed = resetAllowed(process.env);
      if (!allowed.ok) {
        console.error(`dev:reset refused: ${allowed.reason ?? ''}`);
        return 2;
      }
      const ok =
        psql('DROP DATABASE IF EXISTS procedureos WITH (FORCE)') &&
        psql('CREATE DATABASE procedureos') &&
        BOOTSTRAP_SQL.every((file) => psqlFile(file));
      if (!ok) return 1;
      // Migrations (S02 runner, IF-04) and demo seed (S19, IF-44) are wired here when they land.
      console.log('dev:reset: database recreated; MIGRATIONS_PENDING_IF04 SEED_PENDING_IF44');
      return 0;
    }
    case undefined:
    default:
      console.error('usage: dev-stack.ts up|down|reset');
      return 2;
  }
}

if (isMain(import.meta.url)) process.exit(main(process.argv[2]));
