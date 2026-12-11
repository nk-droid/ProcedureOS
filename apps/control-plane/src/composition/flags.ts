import type { Clock } from '@procedureos/contracts';
import { CachedFlagReader, FlagChangeListener, FlagRegistry } from '@procedureos/kernel';
import type {
  CommandRegistry,
  Database,
  FlagListenerEvent,
  QueryRegistry,
} from '@procedureos/kernel';
import { Counter, Gauge } from 'prom-client';
import type { Registry } from 'prom-client';
import { CompositionError } from './ports.js';
import type { TelemetryLogger } from './tenancy.js';

/**
 * The flags tenants may override (S02-DR-110): module flags register here before the registry is
 * sealed. `setFeatureFlag` refuses any other key (`UNKNOWN_FLAG`), and every flag an operation is
 * gated by must be here ({@link checkFlagReferences}). No module flag has landed yet.
 */
export function flagDefinitions(): FlagRegistry {
  return new FlagRegistry().seal();
}

export type FlagTelemetry = {
  readonly onExpired: (key: string) => void;
  readonly onListenerEvent: (event: FlagListenerEvent) => void;
};

export type FlagCompositionDeps = {
  /** Sealed; see {@link flagDefinitions}. */
  readonly definitions: FlagRegistry;
  readonly db: Pick<Database, 'withReadTx' | 'listen'>;
  readonly clock: Clock;
  readonly telemetry?: FlagTelemetry;
};

export type ComposedFlags = {
  readonly definitions: FlagRegistry;
  /** The S6 flag snapshots of the command and query buses (30 s cache). */
  readonly reader: CachedFlagReader;
  /** Evicts changed keys on `NOTIFY pos_flags`; start it with the server, close it on shutdown. */
  readonly changes: FlagChangeListener;
};

/** The flag cache of the `api` role and the listener that keeps it current (S02 design §5.13). */
export function composeFlags(deps: FlagCompositionDeps): ComposedFlags {
  const { definitions, db, clock, telemetry } = deps;
  const reader = new CachedFlagReader({
    flags: definitions,
    db,
    clock,
    ...(telemetry === undefined ? {} : { onExpired: telemetry.onExpired }),
  });
  const changes = new FlagChangeListener({
    db,
    cache: reader,
    ...(telemetry === undefined ? {} : { onEvent: telemetry.onListenerEvent }),
  });
  return { definitions, reader, changes };
}

/**
 * S02 flag metrics and logs (S02 design §8): `pos_flag_cache_invalidations_total`,
 * `pos_flag_expired_total{key}` (keys are bounded by the registry), whether the cache hears
 * `pos_flags`, and `flag.changed` for each notification.
 */
export function flagTelemetry(metrics: Registry, logger: TelemetryLogger): FlagTelemetry {
  const invalidations = new Counter({
    name: 'pos_flag_cache_invalidations_total',
    help: 'Flag cache evictions on NOTIFY pos_flags.',
    registers: [metrics],
  });
  const expired = new Counter({
    name: 'pos_flag_expired_total',
    help: 'Flag evaluations that fell back past an expired flag or override, by flag key.',
    labelNames: ['key'],
    registers: [metrics],
  });
  const up = new Gauge({
    name: 'pos_flag_cache_listener_up',
    help: 'Whether the flag cache hears pos_flags (1) or relies on its TTL alone (0).',
    registers: [metrics],
  });
  up.set(0);
  return {
    onExpired: (key) => {
      expired.inc({ key });
    },
    onListenerEvent: (event) => {
      switch (event.type) {
        case 'listening':
          up.set(1);
          logger.info({ reconnected: event.reconnected }, 'flags.listener.listening');
          return;
        case 'changed':
          invalidations.inc();
          logger.info({ flagKey: event.key ?? null }, 'flag.changed');
          return;
        case 'lost':
          up.set(0);
          logger.warn({ errorName: event.errorName }, 'flags.listener.lost');
          return;
        case 'connect_failed':
          up.set(0);
          logger.warn(
            { attempt: event.attempt, retryInMs: event.retryInMs, errorName: event.errorName },
            'flags.listener.connect_failed',
          );
          return;
        case 'closed':
          up.set(0);
      }
    },
  };
}

type GatedRegistry = {
  names(): readonly string[];
  get(name: string): { readonly flag: string | undefined } | undefined;
};

export type FlagReferences = {
  readonly definitions: Pick<FlagRegistry, 'get'>;
  readonly commands: Pick<CommandRegistry, 'names' | 'get'>;
  readonly queries: Pick<QueryRegistry, 'names' | 'get'>;
};

/**
 * Refuses to start while an operation is gated by a flag that is not defined, or by a variant
 * flag: S6 could never evaluate it, and every call would fail as a defect (S02-DR-016, S02-DR-110).
 */
export function checkFlagReferences(references: FlagReferences): void {
  const problems: string[] = [];
  const check = (kind: string, registry: GatedRegistry) => {
    for (const name of registry.names()) {
      const flag = registry.get(name)?.flag;
      if (flag === undefined) continue;
      const definition = references.definitions.get(flag);
      if (definition === undefined) {
        problems.push(`${kind} ${name} is gated by ${flag}, which is not defined`);
      } else if (definition.type !== 'boolean') {
        problems.push(`${kind} ${name} is gated by ${flag}, which is not a boolean flag`);
      }
    }
  };
  check('command', references.commands);
  check('query', references.queries);
  if (problems.length === 0) return;
  throw new CompositionError(
    `${String(problems.length)} operation(s) are gated by an unusable flag: ${problems.join('; ')}`,
  );
}
