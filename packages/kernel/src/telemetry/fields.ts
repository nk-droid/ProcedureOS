import { KernelInvariantError } from '../errors/invariant.js';

/**
 * The log field allow-list (S02 design §8.1, S02-DR-120). A log line carries the base fields and
 * context fields from the allow-list only; every other field, and every allow-listed field whose
 * value is not of its declared kind, is dropped and counted (`pos_log_fields_dropped_total`).
 * Values are scalars or flat lists of scalars: a nested object never reaches a log line, so
 * neither does whatever it holds.
 */

/**
 * What an allow-listed field may hold. `string`: up to {@link MAX_LOG_STRING_LENGTH} characters;
 * `number`: finite; `scalar`: any of string, number, boolean; `names`: up to
 * {@link MAX_LOG_LIST_LENGTH} names (field names, kinds), each up to {@link MAX_LOG_NAME_LENGTH}
 * characters; `fieldErrors`: paths and codes of a validation failure; `error`: an error, written
 * by {@link serializeLogError}.
 */
export const LOG_FIELD_KINDS = [
  'string',
  'number',
  'boolean',
  'scalar',
  'names',
  'fieldErrors',
  'error',
] as const;
export type LogFieldKind = (typeof LOG_FIELD_KINDS)[number];

/** Allow-listed fields by name. */
export type LogFieldSpecs = Readonly<Record<string, LogFieldKind>>;

/** Longer strings are dropped, never truncated: a prefix can still leak. */
export const MAX_LOG_STRING_LENGTH = 256;
export const MAX_LOG_LIST_LENGTH = 64;
export const MAX_LOG_NAME_LENGTH = 64;
/** Stack frames kept by the `err` serializer. */
export const MAX_LOG_STACK_FRAMES = 20;

/**
 * Base fields (S02-DR-120): `ts`, `level` and `msg` are written by the logger, the others are set
 * once per process. Log calls cannot set or override them.
 */
export const BASE_LOG_FIELDS = [
  'ts',
  'level',
  'msg',
  'service',
  'role',
  'env',
  'version',
  'instanceId',
] as const;

/** Context fields (S02 design §8.1). */
export const KERNEL_LOG_FIELDS: LogFieldSpecs = Object.freeze({
  // Correlation
  correlationId: 'string',
  causationId: 'string',
  traceId: 'string',
  spanId: 'string',
  commandId: 'string',
  // Tenant and principal: people and installations only as pseudonyms (S02-DR-121).
  tenantId: 'string',
  principalType: 'string',
  principalHash: 'string',
  installationHash: 'string',
  cloudHash: 'string',
  surface: 'string',
  agent: 'string',
  toolKey: 'string',
  environmentType: 'string',
  // Operation
  route: 'string',
  httpStatus: 'number',
  command: 'string',
  query: 'string',
  stage: 'string',
  code: 'string',
  result: 'string',
  durationMs: 'number',
  attempt: 'number',
  maxAttempts: 'number',
  task: 'string',
  jobId: 'scalar',
  jobKey: 'string',
  queue: 'string',
  consumerKey: 'string',
  eventType: 'string',
  eventId: 'string',
  eventKind: 'string',
  inboundId: 'string',
  dlqId: 'string',
  outboxId: 'string',
  aggregateType: 'string',
  aggregateId: 'string',
  revision: 'number',
  flagKey: 'string',
  migrationVersion: 'scalar',
  partition: 'string',
  count: 'number',
  bytes: 'number',
  lagMs: 'number',
  fieldErrorPaths: 'fieldErrors',
  signal: 'string',
  reason: 'string',
  kid: 'string',
  removedFields: 'names',
  // Usage (S02-DR-126): one `tenant.usage` line per tenant and flush window.
  from: 'string',
  to: 'string',
  commands: 'number',
  queries: 'number',
  jobs: 'number',
  auditRows: 'number',
  outboxEvents: 'number',
  bytesIn: 'number',
  // Error: name, code, SQLSTATE and (outside prod) stack frames only.
  err: 'error',
});

/**
 * Names no composition may allow-list, compared case-insensitively: raw identities, which are
 * logged only as pseudonyms (S02-DR-121), and secrets, headers and bodies.
 */
export const DENIED_LOG_FIELDS: readonly string[] = Object.freeze([
  'accountId',
  'accountIds',
  'principal',
  'principalRef',
  'installationId',
  'cloudId',
  'email',
  'emailAddress',
  'displayName',
  'token',
  'tokens',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
  'headers',
  'password',
  'secret',
  'payload',
  'body',
  'params',
]);

const FIELD_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
const DENIED = new Set(DENIED_LOG_FIELDS.map((name) => name.toLowerCase()));
const BASE = new Set<string>(BASE_LOG_FIELDS);

/**
 * The kernel's allow-list plus `extra`, fields a composition logs beyond §8.1 (S22 owns the
 * allow-list's content). Throws `KernelInvariantError` for an extra field that is malformed,
 * denied, a base field, or a kernel field with another kind.
 */
export function logFieldSpecs(extra: LogFieldSpecs = {}): LogFieldSpecs {
  const specs: Record<string, LogFieldKind> = { ...KERNEL_LOG_FIELDS };
  for (const [name, kind] of Object.entries(extra)) {
    const fail = (problem: string) =>
      new KernelInvariantError('telemetry.log_field', `log field ${name} ${problem}`);
    if (!FIELD_NAME.test(name)) throw fail('is not a camelCase name');
    if (DENIED.has(name.toLowerCase())) throw fail('may never be logged');
    if (BASE.has(name)) throw fail('is a base field');
    if (!(LOG_FIELD_KINDS as readonly string[]).includes(kind)) throw fail('has no known kind');
    const existing = specs[name];
    if (existing !== undefined && existing !== kind) throw fail(`is already a ${existing} field`);
    specs[name] = kind;
  }
  return Object.freeze(specs);
}

/** Whether to keep stack frames of logged errors: never in prod (S02-DR-120). */
export type LogFieldFilterOptions = {
  readonly stack: boolean;
};

/** A filtered copy of one line's (or one child logger's) fields, and how many were dropped. */
export type FilteredLogFields = {
  readonly fields: Record<string, unknown>;
  readonly dropped: number;
};

const INVALID = Symbol('invalid');
type Checked = unknown;

/**
 * Keeps the fields of `input` that `specs` allow-lists and whose values have the declared kind,
 * plus, when `base` is set, base fields with string values (the logger's own bindings). `null`
 * and `undefined` values are left out without counting; everything else left out counts as one
 * dropped field. Never throws: a field whose getter throws is dropped.
 */
export function filterLogFields(
  input: unknown,
  specs: LogFieldSpecs,
  options: LogFieldFilterOptions,
  base = false,
): FilteredLogFields {
  const fields: Record<string, unknown> = {};
  if (input === null || input === undefined) return { fields, dropped: 0 };
  if (typeof input !== 'object') return { fields, dropped: 1 };
  let keys: string[];
  try {
    keys = Object.keys(input);
  } catch {
    return { fields, dropped: 1 };
  }
  let dropped = 0;
  for (const key of keys) {
    let value: unknown;
    try {
      value = (input as Record<string, unknown>)[key];
    } catch {
      dropped += 1;
      continue;
    }
    if (value === undefined || value === null) continue;
    const kind: LogFieldKind | undefined =
      base && BASE.has(key) ? 'string' : Object.hasOwn(specs, key) ? specs[key] : undefined;
    const checked = kind === undefined ? INVALID : checkValue(kind, value, options);
    if (checked === INVALID) {
      dropped += 1;
      continue;
    }
    fields[key] = checked;
  }
  return { fields, dropped };
}

function checkValue(kind: LogFieldKind, value: unknown, options: LogFieldFilterOptions): Checked {
  switch (kind) {
    case 'string':
      return isLogString(value) ? value : INVALID;
    case 'number':
      return isLogNumber(value) ? value : INVALID;
    case 'boolean':
      return typeof value === 'boolean' ? value : INVALID;
    case 'scalar':
      return isLogString(value) || isLogNumber(value) || typeof value === 'boolean'
        ? value
        : INVALID;
    case 'names':
      return checkList(value, (item) =>
        typeof item === 'string' && item.length > 0 && item.length <= MAX_LOG_NAME_LENGTH
          ? item
          : INVALID,
      );
    case 'fieldErrors':
      return checkList(value, checkFieldError);
    case 'error':
      return serializeLogError(value, options) ?? INVALID;
  }
}

function isLogString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_LOG_STRING_LENGTH;
}

function isLogNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A copy of a flat list whose every item passes `check`; otherwise invalid as a whole. */
function checkList(value: unknown, check: (item: unknown) => Checked): Checked {
  if (!Array.isArray(value) || value.length > MAX_LOG_LIST_LENGTH) return INVALID;
  const items: unknown[] = [];
  for (const item of value as unknown[]) {
    const checked = check(item);
    if (checked === INVALID) return INVALID;
    items.push(checked);
  }
  return items;
}

/** A path, or `{ path, code }` with nothing else: never the offending value. */
function checkFieldError(item: unknown): Checked {
  if (isLogString(item)) return item;
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return INVALID;
  const keys = Object.keys(item);
  if (keys.some((key) => key !== 'path' && key !== 'code')) return INVALID;
  const { path, code } = item as { path?: unknown; code?: unknown };
  if (!isLogString(path) || (code !== undefined && !isLogString(code))) return INVALID;
  return code === undefined ? { path } : { path, code };
}

/** What the `err` serializer writes (S02-DR-120). */
export type SerializedLogError = {
  readonly name: string;
  /** A catalog or system code (`DEPENDENCY_UNAVAILABLE`, `ECONNRESET`); never a SQLSTATE. */
  readonly code?: string;
  /** The SQLSTATE of the error or of the first database error in its `cause` chain. */
  readonly sqlState?: string;
  /** `<name>` and its stack frames, without the message; omitted in prod. */
  readonly stack?: string;
};

const ERROR_NAME = /^[A-Za-z_$][A-Za-z0-9_$.-]{0,63}$/;
const ERROR_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const STACK_FRAME = /^\s+at\s/;
const MAX_CAUSE_DEPTH = 8;

/**
 * The `err` serializer (S02-DR-120): an error's name, code, SQLSTATE and stack frames, nothing
 * else. Its message never appears, not even as the first line of the stack, and nor do database
 * error fields (`detail`, `where`, `hint`, `parameters`, …) that can carry row values. Reads only
 * those properties, so circular references in the error or its `cause` chain are harmless.
 * `undefined` for anything that is not an object.
 */
export function serializeLogError(
  error: unknown,
  options: LogFieldFilterOptions,
): SerializedLogError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const nameValue = read(error, 'name');
  const name = typeof nameValue === 'string' && ERROR_NAME.test(nameValue) ? nameValue : 'Error';
  const ownCode = read(error, 'code');
  const database = isDatabaseError(error);
  const code =
    !database && (typeof ownCode === 'string' || typeof ownCode === 'number')
      ? String(ownCode)
      : undefined;
  const sqlState = findSqlState(error);
  const stack = options.stack ? stackFrames(name, read(error, 'stack')) : undefined;
  return {
    name,
    ...(code !== undefined && ERROR_CODE.test(code) ? { code } : {}),
    ...(sqlState === undefined ? {} : { sqlState }),
    ...(stack === undefined ? {} : { stack }),
  };
}

/** A property read that survives throwing getters and proxies. */
function read(target: object, key: string): unknown {
  try {
    return (target as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** node-postgres `DatabaseError`: a SQLSTATE `code` beside the server's `severity`. */
function isDatabaseError(error: object): boolean {
  const code = read(error, 'code');
  return (
    typeof code === 'string' &&
    SQLSTATE.test(code) &&
    typeof (read(error, 'severity') ?? read(error, 'routine')) === 'string'
  );
}

/** The SQLSTATE of `error` or of the first database error down its `cause` chain. */
function findSqlState(error: object): string | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null || seen.has(current)) return undefined;
    seen.add(current);
    if (isDatabaseError(current)) return read(current, 'code') as string;
    const sqlState = read(current, 'sqlState') ?? read(current, 'sqlstate');
    if (typeof sqlState === 'string' && SQLSTATE.test(sqlState)) return sqlState;
    current = read(current, 'cause');
  }
  return undefined;
}

/** `name` and the stack's frame lines: the header (`Name: message`) is replaced by the name. */
function stackFrames(name: string, stack: unknown): string | undefined {
  if (typeof stack !== 'string') return undefined;
  const frames = stack
    .split('\n')
    .filter((line) => STACK_FRAME.test(line))
    .slice(0, MAX_LOG_STACK_FRAMES)
    .map((line) => line.slice(0, MAX_LOG_STRING_LENGTH));
  return [name, ...frames].join('\n');
}
