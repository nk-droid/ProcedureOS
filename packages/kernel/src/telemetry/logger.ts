import { pino } from 'pino';
import type { Bindings, ChildLoggerOptions, DestinationStream, LogFn, Logger } from 'pino';
import type { LogLevel, PosEnv, PosRole } from '../config/schema.js';
import { filterLogFields, logFieldSpecs } from './fields.js';
import type { LogFieldSpecs } from './fields.js';
import { INVALID_LOG_MESSAGE, isLogMessage } from './messages.js';
import { traceLogFields } from './tracing.js';

/**
 * The process logger (S02-DR-120, S02 design §8.1): pino JSON lines of base fields, allow-listed
 * context fields and a literal event-name message. Safe by construction rather than by redaction:
 *
 * - a field outside the allow-list, or with a value that is not of its declared kind (a nested
 *   object, a long string), is dropped and counted through `onFieldsDropped`, in log calls and in
 *   `child()` bindings alike;
 * - `err` is written by `serializeLogError`: name, code, SQLSTATE and, outside prod, stack frames,
 *   never the message or database detail fields;
 * - a message that is not an event name (`fit.verified`) becomes `log.invalid_message`, and
 *   printf-style arguments are dropped rather than formatted into it;
 * - accountIds, installation IDs and cloud IDs are not allow-listed: log `principalHash`,
 *   `installationHash` and `cloudHash` (principal-hash.ts) instead.
 */

export type KernelLoggerOptions = {
  readonly level: LogLevel;
  /** Base field `service`, e.g. `procedureos-control-plane`. */
  readonly service: string;
  readonly role?: PosRole;
  /** `POS_ENV`; stack frames of errors are omitted in `prod`. */
  readonly env?: PosEnv;
  readonly version?: string;
  readonly instanceId?: string;
  /** Fields the composition logs beyond S02 design §8.1; see `logFieldSpecs`. */
  readonly fields?: LogFieldSpecs;
  /** `pos_log_fields_dropped_total`: how many fields a line or a child's bindings lost. */
  readonly onFieldsDropped?: (count: number) => void;
};

/**
 * Creates the logger. Throws `KernelInvariantError` for an `options.fields` entry the allow-list
 * refuses (a denied or base name, or a kernel field with another kind).
 */
export function createLogger(
  options: KernelLoggerOptions,
  destination?: DestinationStream,
): Logger {
  const specs = logFieldSpecs(options.fields);
  const stack = options.env !== 'prod';
  const count = (dropped: number): void => {
    if (dropped === 0) return;
    try {
      options.onFieldsDropped?.(dropped);
    } catch {
      // Telemetry about telemetry must never fail a log call.
    }
  };
  const filter = (input: unknown, base: boolean): Record<string, unknown> => {
    const { fields, dropped } = filterLogFields(input, specs, { stack }, base);
    count(dropped);
    return fields;
  };
  const message = (value: unknown): string => {
    if (isLogMessage(value)) return value;
    if (value !== undefined) count(1);
    return INVALID_LOG_MESSAGE;
  };

  const logger = pino(
    {
      level: options.level,
      base: baseFields(options),
      timestamp: () => `,"ts":"${new Date().toISOString()}"`,
      messageKey: 'msg',
      errorKey: 'err',
      // Errors are serialized by the field filter, before pino's serializers would run.
      serializers: {},
      formatters: {
        level: (label) => ({ level: label }),
        // Only the root's bindings, `base`, go through here: base fields allowed.
        bindings: (bindings) => filter(bindings, true),
        // A line written inside a sampled span names it, joining logs to the trace (§8.3).
        log: (fields) => ({ ...filter(fields, false), ...traceLogFields() }),
      },
      hooks: {
        logMethod(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
          const [first, ...rest] = args as unknown[];
          if (typeof first === 'string') {
            // `(msg, ...values)`: values would be formatted into the message; drop them instead.
            count(rest.length);
            method.call(this, message(first));
            return;
          }
          const [second, ...extra] = rest;
          count(extra.length);
          const fields = first instanceof Error ? { err: first } : (first ?? {});
          method.call(this, fields, message(second));
        },
      },
    },
    destination,
  );

  // pino resets a child's bindings formatter and lets child options replace the log formatter,
  // serializers and message prefix. Children (Fastify's request loggers among them) inherit these
  // overrides: their bindings are filtered like log fields, and of their options only `level`
  // is kept.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the child as `this`
  const pinoChild = logger.child;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the child as `this`
  const pinoSetBindings = logger.setBindings;
  const childBindings = (bindings: Bindings): Record<string, unknown> => filter(bindings, false);
  Object.defineProperties(logger, {
    child: {
      value: function child(this: Logger, bindings: Bindings, childOptions?: ChildLoggerOptions) {
        return pinoChild.call(this, bindings, {
          ...(childOptions?.level === undefined ? {} : { level: childOptions.level }),
          formatters: { bindings: childBindings },
        });
      },
    },
    setBindings: {
      value: function setBindings(this: Logger, bindings: Bindings): void {
        pinoSetBindings.call(this, filter(bindings, false));
      },
    },
  });
  return logger;
}

function baseFields(options: KernelLoggerOptions): Record<string, string> {
  const { service, role, env, version, instanceId } = options;
  return {
    service,
    ...(role === undefined ? {} : { role }),
    ...(env === undefined ? {} : { env }),
    ...(version === undefined ? {} : { version }),
    ...(instanceId === undefined ? {} : { instanceId }),
  };
}
