import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ListDeadLetterItemsParams, parseId, zDiscardReason } from '@procedureos/contracts';
import type { PrefixedId } from '@procedureos/contracts';
import {
  AuditPayloadRegistry,
  Database,
  KernelAuditWriter,
  PLATFORM_DEAD_LETTER_LIST_MAX,
  PlatformDeadLetters,
  SystemClock,
  UlidGenerator,
  loadConfigOrExit,
} from '@procedureos/kernel';
import type {
  ConfigFor,
  DeadLetterFilter,
  Env,
  PlatformDeadLetterOutcome,
} from '@procedureos/kernel';
import type { Logger } from 'pino';
import { composeTasks } from './composition/tasks.js';
import { createLogger } from './kernel/logging.js';

/**
 * `pos-ops`, the operators' CLI (S02 design §4.8), run as a one-off task of the image with the
 * worker's configuration and its `pos_kernel` credentials: `node ops-cli.js dlq …`. This slice
 * handles platform dead-letter items (tenant NULL; S02-DR-094), which no tenant admin can reach:
 *
 *   dlq list --platform [--status S] [--source-kind K] [--task T] [--limit N]
 *   dlq replay <dlqId> --platform --operator <name>
 *   dlq discard <dlqId> --platform --operator <name> --reason <10 to 500 characters>
 *
 * Tenant items are replayed and discarded through the admin API only, so `--platform` is required.
 * Output is JSON lines on stdout: `ops.dlq.item` per listed item (never its payload) and, for a
 * change, an `ops.action` record — platform items have no tenant audit trail, so that record is
 * theirs. These records are the command's result, written as they are; the process logger, which
 * keeps only allow-listed fields (S02-DR-120), writes its diagnostics to stderr. Exit codes: 0 ok,
 * 1 failure, 2 usage, 3 no such platform item, 4 the item was not changed (not `OPEN`, task
 * unknown, payload no longer valid), 78 invalid configuration.
 */
export const EXIT = { ok: 0, failure: 1, usage: 2, notFound: 3, refused: 4 } as const;

export type CliIo = {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

const OPS_SERVICE = 'procedureos-ops';

/** Writes one result record as a JSON line on stdout. */
function emit(io: CliIo, event: 'ops.dlq.item' | 'ops.action', fields: object): void {
  io.out(
    `${JSON.stringify({ ts: new Date().toISOString(), service: OPS_SERVICE, event, ...fields })}\n`,
  );
}

/** What the subcommands use; {@link connectOps} opens it over the database. */
export type OpsPorts = {
  readonly deadLetters: Pick<PlatformDeadLetters, 'list' | 'replay' | 'discard'>;
  readonly close: () => Promise<void>;
};

export type OpsConnect = (config: ConfigFor<'worker'>, logger: Logger) => OpsPorts;

const USAGE = `usage: pos-ops dlq list --platform [--status <status>] [--source-kind <kind>] [--task <key>] [--limit <1-${String(PLATFORM_DEAD_LETTER_LIST_MAX)}>]
       pos-ops dlq replay <dlqId> --platform --operator <name>
       pos-ops dlq discard <dlqId> --platform --operator <name> --reason <10 to 500 characters>
`;

const DEFAULT_LIST_LIMIT = 50;

/** An operator handle, as recorded in `resolved_by` (`ops:<name>`). */
const OPERATOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type Request =
  | { readonly kind: 'list'; readonly filter: DeadLetterFilter; readonly limit: number }
  | { readonly kind: 'replay'; readonly dlqId: PrefixedId<'dlq'>; readonly operator: string }
  | {
      readonly kind: 'discard';
      readonly dlqId: PrefixedId<'dlq'>;
      readonly operator: string;
      readonly reason: string;
    };

class UsageError extends Error {}

const OPTIONS = {
  platform: { type: 'boolean' },
  status: { type: 'string' },
  'source-kind': { type: 'string' },
  task: { type: 'string' },
  limit: { type: 'string' },
  operator: { type: 'string' },
  reason: { type: 'string' },
} as const;

function parsedArgs(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** The request `argv` makes, or a {@link UsageError} naming what is wrong with it. */
export function parseRequest(argv: readonly string[]): Request {
  const { values, positionals } = parsedArgs(argv);
  const [group, action, target, ...extra] = positionals;
  if (group !== 'dlq') throw new UsageError('the only command group is dlq');
  if (values.platform !== true) {
    throw new UsageError('tenant items are handled through the admin API; pass --platform');
  }
  if (extra.length > 0) throw new UsageError(`unexpected argument ${String(extra[0])}`);

  if (action === 'list') {
    if (target !== undefined) throw new UsageError(`unexpected argument ${target}`);
    if (values.operator !== undefined || values.reason !== undefined) {
      throw new UsageError('list takes no --operator or --reason');
    }
    const filter = ListDeadLetterItemsParams.safeParse({
      status: values.status,
      sourceKind: values['source-kind'],
      task: values.task,
    });
    if (!filter.success) throw new UsageError('--status, --source-kind or --task is invalid');
    const limit = values.limit === undefined ? DEFAULT_LIST_LIMIT : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > PLATFORM_DEAD_LETTER_LIST_MAX) {
      throw new UsageError(
        `--limit must be an integer from 1 to ${String(PLATFORM_DEAD_LETTER_LIST_MAX)}`,
      );
    }
    return { kind: 'list', filter: filter.data, limit };
  }

  if (action !== 'replay' && action !== 'discard') {
    throw new UsageError('dlq takes list, replay or discard');
  }
  if (
    values.status !== undefined ||
    values['source-kind'] !== undefined ||
    values.task !== undefined ||
    values.limit !== undefined
  ) {
    throw new UsageError(`${action} takes no list filters`);
  }
  const dlqId = target === undefined ? undefined : parseId(target, 'dlq');
  if (dlqId?.ok !== true) throw new UsageError(`${action} needs a dead-letter item ID (dlq_…)`);
  const operator = values.operator;
  if (operator === undefined || !OPERATOR.test(operator)) {
    throw new UsageError('--operator must be a handle of 1 to 64 letters, digits, ., _ or -');
  }
  if (action === 'replay') {
    if (values.reason !== undefined) throw new UsageError('replay takes no --reason');
    return { kind: 'replay', dlqId: dlqId.value, operator };
  }
  const reason = zDiscardReason.safeParse(values.reason);
  if (!reason.success) throw new UsageError('discard needs a --reason of 10 to 500 characters');
  return { kind: 'discard', dlqId: dlqId.value, operator, reason: reason.data };
}

/** The database-backed ports, over the task registry every role composes. */
export const connectOps: OpsConnect = (config, logger) => {
  const clock = new SystemClock();
  const ids = new UlidGenerator();
  const db = new Database(config, {
    onPoolError: (pool, error) => {
      logger.error({ pool, errorName: error.name }, 'db.pool_error');
    },
  });
  // Replays only enqueue work: nothing here audits, the worker's runs do.
  const audit = new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: config.POS_ENV === 'local' || config.POS_ENV === 'dev',
  });
  const { scheduler } = composeTasks({ db, clock, ids, audit });
  return {
    deadLetters: new PlatformDeadLetters({ db, scheduler, clock }),
    close: () => db.end(),
  };
};

async function execute(request: Request, ports: OpsPorts, io: CliIo): Promise<number> {
  switch (request.kind) {
    case 'list': {
      for (const item of await ports.deadLetters.list(request.filter, request.limit)) {
        emit(io, 'ops.dlq.item', { item });
      }
      return EXIT.ok;
    }
    case 'replay':
      return reported(request, await ports.deadLetters.replay(request.dlqId), io);
    case 'discard':
      return reported(
        request,
        await ports.deadLetters.discard(request.dlqId, {
          operator: request.operator,
          reason: request.reason,
        }),
        io,
      );
  }
}

/** Records a change as `ops.action`; a missing or unchanged item goes to stderr. */
function reported(
  request: Extract<Request, { kind: 'replay' | 'discard' }>,
  outcome: PlatformDeadLetterOutcome,
  io: CliIo,
): number {
  if (!outcome.found) {
    io.err(`pos-ops: ${request.dlqId} is not a platform dead-letter item\n`);
    return EXIT.notFound;
  }
  const { before, result } = outcome;
  if (!result.ok) {
    io.err(`pos-ops: ${request.dlqId} was not changed: ${result.reason}\n`);
    return EXIT.refused;
  }
  emit(io, 'ops.action', {
    action: request.kind === 'replay' ? 'kernel.dlq.replay' : 'kernel.dlq.discard',
    principalRef: `ops:${request.operator}`,
    dlqId: result.dlqId,
    sourceKind: before.sourceKind,
    task: before.task,
    correlationId: before.correlationId,
    before: { status: before.status, revision: before.revision },
    after: { status: result.status, revision: result.revision },
    ...(result.jobKey === undefined ? {} : { jobKey: result.jobKey }),
  });
  return EXIT.ok;
}

class ExitRequest extends Error {
  constructor(readonly code: number) {
    super(`exit ${String(code)}`);
  }
}

export async function main(
  argv: readonly string[],
  env: Env,
  io: CliIo,
  connect: OpsConnect = connectOps,
): Promise<number> {
  let request: Request;
  try {
    request = parseRequest(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`pos-ops: ${error.message}\n${USAGE}`);
    return EXIT.usage;
  }
  const config = loadConfigOrExit('worker', env, {
    exit: (code) => {
      throw new ExitRequest(code);
    },
    writeError: io.err,
  });
  const logger = createLogger({ level: 'info', service: OPS_SERVICE }, { write: io.err });
  const ports = connect(config, logger);
  try {
    return await execute(request, ports, io);
  } finally {
    await ports.close();
  }
}

/** Runs `main` and converts the result (or a config exit) into a process exit code. */
export async function run(
  argv: readonly string[],
  env: Env,
  io: CliIo,
  connect: OpsConnect = connectOps,
): Promise<number> {
  try {
    return await main(argv, env, io, connect);
  } catch (error) {
    if (error instanceof ExitRequest) return error.code;
    io.err(`pos-ops: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.failure;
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
