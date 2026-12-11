import {
  CommandRejected,
  IAM_EVENTS,
  TENANCY_EVENTS,
  buildEventRegistry,
} from '@procedureos/contracts';
import type { AuthorizationService, Clock, IdGenerator } from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  CommandBus,
  KernelJobScheduler,
  KernelOutboxWriter,
} from '@procedureos/kernel';
import type {
  CommandBusHooks,
  CommandRegistry,
  Database,
  FlagReader,
  KernelAuditWriter,
  Secret,
  TaskRegistry,
} from '@procedureos/kernel';
import { Counter, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import { commandDispatcher } from '../kernel/http/command-dispatcher.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import type { TelemetryLogger } from './tenancy.js';

/** Every event a command handler may emit, plus the kernel's `CommandRejected` (S02-DR-101). */
export const COMMAND_EVENTS = buildEventRegistry([
  CommandRejected,
  ...TENANCY_EVENTS,
  ...IAM_EVENTS,
]);

export type CommandCompositionDeps = {
  /** Sealed; modules register their commands before composition. */
  readonly registry: CommandRegistry;
  /** The same sealed registry the worker runs, so jobs scheduled here run there. */
  readonly tasks: TaskRegistry;
  /** Aggregate locks of the modules whose commands are registered. */
  readonly locks?: AggregateLockRegistry;
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly flags: FlagReader;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /** The bus registers each command's `auditPayload` with this writer's payload registry. */
  readonly audit: KernelAuditWriter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** `TELEMETRY_PSEUDONYM_SALT`, for `CommandRejected.principalPseudonym`. */
  readonly pseudonymSalt: Secret<Uint8Array>;
  readonly hooks: CommandBusHooks;
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
};

export type ComposedCommands = {
  /** Routes `POST /v1/cmd/{name}` to the command bus. */
  readonly dispatcher: RouteDispatcher;
  /** For internal callers (`dispatch`): jobs and event consumers. */
  readonly bus: CommandBus;
};

/** The command bus of the `api` role (S02 design §5.3) and its HTTP dispatcher. */
export function composeCommands(deps: CommandCompositionDeps): ComposedCommands {
  const bus = new CommandBus({
    registry: deps.registry,
    db: deps.db,
    flags: deps.flags,
    authz: deps.authz,
    locks: deps.locks ?? new AggregateLockRegistry(),
    audit: deps.audit,
    outbox: new KernelOutboxWriter({ ids: deps.ids, events: COMMAND_EVENTS }),
    events: COMMAND_EVENTS,
    jobs: new KernelJobScheduler({ tasks: deps.tasks, ids: deps.ids }),
    clock: deps.clock,
    ids: deps.ids,
    pseudonymSalt: deps.pseudonymSalt,
    hooks: deps.hooks,
  });
  const dispatcher = commandDispatcher({
    registry: deps.registry,
    bus,
    ...(deps.onIdentityFieldsIgnored === undefined
      ? {}
      : { onIdentityFieldsIgnored: deps.onIdentityFieldsIgnored }),
  });
  return { dispatcher, bus };
}

/** The pino levels the command telemetry writes; messages are literal event names. */
export type CommandLogger = TelemetryLogger & {
  error(fields: object, event: string): void;
};

const SECONDS_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/**
 * S02 command metrics and logs (S02 design §8.1, §8.2): outcomes by command, result, code and
 * stage; transaction retries; replays; rejection writes that failed (E-16). Labels are registered
 * names, catalog codes and stages only, never payload values.
 */
export function commandTelemetry(
  metrics: Registry,
  logger: CommandLogger,
  onInvariant: (invariant: string, security: boolean) => void,
): CommandBusHooks {
  const commands = new Counter({
    name: 'pos_command_total',
    help: 'Commands, by command, result, error code and stage.',
    labelNames: ['command', 'result', 'code', 'stage'],
    registers: [metrics],
  });
  const duration = new Histogram({
    name: 'pos_command_duration_seconds',
    help: 'Command duration, by command and result.',
    labelNames: ['command', 'result'],
    buckets: SECONDS_BUCKETS,
    registers: [metrics],
  });
  const replays = new Counter({
    name: 'pos_idempotency_replays_total',
    help: 'Stored responses replayed for a repeated idempotency key, by command.',
    labelNames: ['command'],
    registers: [metrics],
  });
  const retries = new Counter({
    name: 'pos_tx_retries_total',
    help: 'Command transactions retried, by reason.',
    labelNames: ['reason'],
    registers: [metrics],
  });
  const writeFailures = new Counter({
    name: 'pos_audit_rejection_write_failures_total',
    help: 'Rejections whose audit row and event could not be written.',
    registers: [metrics],
  });

  return {
    onCompleted: (summary) => {
      const { command, result, correlationId, durationMs } = summary;
      commands.inc({ command, result, code: summary.code ?? '', stage: summary.stage ?? '' });
      duration.observe({ command, result }, durationMs / 1000);
      switch (result) {
        case 'SUCCEEDED':
          logger.info({ command, correlationId, durationMs }, 'command.succeeded');
          return;
        case 'REPLAYED':
          replays.inc({ command });
          logger.info({ command, correlationId, durationMs }, 'command.replayed');
          return;
        case 'REJECTED':
          logger.info(
            { command, correlationId, durationMs, code: summary.code, stage: summary.stage },
            'command.rejected',
          );
      }
    },
    onTxRetry: (reason) => {
      retries.inc({ reason });
    },
    onInvariant,
    onRejectionWriteFailed: ({ command, stage, code, correlationId, error }) => {
      writeFailures.inc();
      const errorName = error instanceof Error ? error.name : 'unknown';
      logger.error(
        { command, stage, code, correlationId, errorName },
        'audit.rejection_write_failed',
      );
    },
  };
}
