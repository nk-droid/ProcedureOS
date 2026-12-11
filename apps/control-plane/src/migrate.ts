import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigOrExit } from '@procedureos/kernel';
import type { Env } from '@procedureos/kernel';
import {
  MigrationError,
  dumpSchema,
  installGraphileWorker,
  migrateUp,
  migrationConnection,
  migrationStatus,
  verifyMigrations,
} from '@procedureos/kernel/migrate';

/**
 * `migrate` role entry point (S02-DR-058): `node migrate.js up|status|verify|snapshot`.
 * Exit codes: 0 ok, 1 failure, 2 usage, 3 checksum drift, 4 lock wait exceeded,
 * 5 contract-phase migration blocked, 78 invalid configuration.
 * Options: `--dir <migrations>`, `--pg-dump <path>` (snapshot only).
 */
export const COMMANDS = ['up', 'status', 'verify', 'snapshot'] as const;
export type Command = (typeof COMMANDS)[number];

export type CliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

/** `migrations/` next to the bundle (image) or the package root (source and dist). */
export function defaultMigrationsDir(from: string = import.meta.url): string {
  const here = dirname(fileURLToPath(from));
  const candidates = [join(here, 'migrations'), join(here, '..', 'migrations')];
  return candidates.find((dir) => existsSync(dir)) ?? candidates[1] ?? here;
}

function option(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

export async function main(argv: readonly string[], env: Env, io: CliIo): Promise<number> {
  const [command = 'up', ...args] = argv;
  if (!(COMMANDS as readonly string[]).includes(command)) {
    io.err(`usage: migrate ${COMMANDS.join('|')} [--dir <path>] [--pg-dump <path>]\n`);
    return 2;
  }
  const config = loadConfigOrExit('migrate', env, {
    exit: (code) => {
      throw new ExitRequest(code);
    },
    writeError: io.err,
  });
  const connection = migrationConnection(config);
  const dir = option(args, '--dir') ?? defaultMigrationsDir();
  const log = (event: string, fields: Record<string, unknown> = {}) => {
    io.out(`${JSON.stringify({ event, ...fields })}\n`);
  };

  try {
    switch (command as Command) {
      case 'up': {
        await migrateUp({
          ...connection,
          dir,
          appliedBy: config.POS_APPLIED_BY ?? config.POS_INSTANCE_ID,
          buildVersion: config.POS_VERSION,
          allowContractPhase: config.POS_ALLOW_CONTRACT_PHASE,
          afterMigrations: () => installGraphileWorker(connection, log),
          log,
        });
        return 0;
      }
      case 'status': {
        for (const entry of await migrationStatus({ ...connection, dir })) {
          log('migrate.status', { version: entry.version, name: entry.name, state: entry.state });
        }
        return 0;
      }
      case 'verify': {
        const result = await verifyMigrations({ ...connection, dir });
        for (const entry of result.entries) {
          log('migrate.verify', { version: entry.version, name: entry.name, state: entry.state });
        }
        log(result.ok ? 'migrate.verify_ok' : 'migrate.verify_failed');
        return result.ok ? 0 : 3;
      }
      case 'snapshot': {
        const pgDump = option(args, '--pg-dump');
        io.out(
          await dumpSchema({
            connectionString: connection.connectionString,
            sslMode: config.DB_SSL_MODE,
            ...(pgDump === undefined ? {} : { pgDump }),
          }),
        );
        return 0;
      }
    }
  } catch (error) {
    if (error instanceof MigrationError) {
      log('migrate.failed', { error: error.name, message: error.message });
      return error.exitCode;
    }
    throw error;
  }
}

class ExitRequest extends Error {
  constructor(readonly code: number) {
    super(`exit ${String(code)}`);
  }
}

/** Runs `main` and converts the result (or a config exit) into a process exit code. */
export async function run(argv: readonly string[], env: Env, io: CliIo): Promise<number> {
  try {
    return await main(argv, env, io);
  } catch (error) {
    if (error instanceof ExitRequest) return error.code;
    io.err(`migrate: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (invokedDirectly) {
  process.exitCode = await run(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });
}
