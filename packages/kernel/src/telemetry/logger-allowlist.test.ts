import type { Principal } from '@procedureos/contracts';
import type { DestinationStream } from 'pino';
import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.js';
import { KernelInvariantError } from '../errors/invariant.js';
import {
  BASE_LOG_FIELDS,
  MAX_LOG_LIST_LENGTH,
  MAX_LOG_STRING_LENGTH,
  serializeLogError,
} from './fields.js';
import { createLogger } from './logger.js';
import type { KernelLoggerOptions } from './logger.js';
import { principalHash } from './principal-hash.js';

const SALT = new Secret(new Uint8Array(32).fill(7));
const ACCOUNT_ID = '5b10ac8d82e05b22cc7d4ef5';
const USER: Principal = { type: 'USER', accountId: ACCOUNT_ID };
const CANARY = 'canary-7f3e9a1c';

type Line = {
  readonly [field: string]: unknown;
  readonly msg?: unknown;
  readonly service?: unknown;
  readonly err?: unknown;
};
const BASE: ReadonlySet<string> = new Set(BASE_LOG_FIELDS);

function capture(options: Partial<KernelLoggerOptions> = {}) {
  const raw: string[] = [];
  const drops: number[] = [];
  const destination: DestinationStream = {
    write: (chunk: string) => {
      raw.push(chunk);
    },
  };
  const logger = createLogger(
    {
      level: 'trace',
      service: 'procedureos-test',
      role: 'api',
      env: 'dev',
      version: '1.2.3',
      instanceId: 'i-1',
      onFieldsDropped: (count) => drops.push(count),
      ...options,
    },
    destination,
  );
  const lines = (): Line[] => raw.map((chunk) => JSON.parse(chunk) as Line);
  const dropped = (): number => drops.reduce((sum, count) => sum + count, 0);
  return { logger, raw, lines, dropped };
}

/** Context fields of a line: everything but the base fields. */
function context(line: Line | undefined): Line {
  return Object.fromEntries(Object.entries(line ?? {}).filter(([field]) => !BASE.has(field)));
}

describe('the logger (S02-DR-120)', () => {
  it('writes the base fields, the level label and the literal message', () => {
    const { logger, lines, dropped } = capture();
    logger.info({ correlationId: 'c-1', durationMs: 12 }, 'command.succeeded');
    const [line] = lines();
    expect(line).toEqual({
      ts: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as string,
      level: 'info',
      msg: 'command.succeeded',
      service: 'procedureos-test',
      role: 'api',
      env: 'dev',
      version: '1.2.3',
      instanceId: 'i-1',
      correlationId: 'c-1',
      durationMs: 12,
    });
    expect(dropped()).toBe(0);
  });

  it('drops and counts unknown fields (S02-AC-039)', () => {
    const { logger, lines, dropped } = capture();
    logger.info({ tenantId: 't-1', note: CANARY, userEmail: CANARY, extra: 1 }, 'command.rejected');
    expect(context(lines()[0])).toEqual({ tenantId: 't-1' });
    expect(dropped()).toBe(3);
  });

  it('never writes an accountId, only its principalHash (S02-AC-039)', () => {
    const { logger, raw, lines, dropped } = capture();
    logger.info(
      {
        accountId: ACCOUNT_ID,
        accountIds: [ACCOUNT_ID],
        principal: USER,
        installationId: 'ari:installation/1',
        principalType: 'USER',
        principalHash: principalHash(SALT, USER),
      },
      'fit.verified',
    );
    expect(context(lines()[0])).toEqual({
      principalType: 'USER',
      principalHash: principalHash(SALT, USER),
    });
    expect(raw.join('')).not.toContain(ACCOUNT_ID);
    expect(raw.join('')).not.toContain('ari:installation/1');
    expect(dropped()).toBe(4);
  });

  it('rejects nested objects and values of the wrong kind in allow-listed fields', () => {
    const { logger, raw, lines, dropped } = capture();
    logger.info(
      {
        tenantId: { id: CANARY },
        route: [CANARY],
        durationMs: '12',
        attempt: Number.NaN,
        reason: 'x'.repeat(MAX_LOG_STRING_LENGTH + 1),
        removedFields: [{ name: CANARY }],
        fieldErrorPaths: [{ path: 'title', code: 'TOO_LONG', value: CANARY }],
        jobId: 42,
        migrationVersion: '0015',
        count: 3,
      },
      'command.rejected',
    );
    expect(context(lines()[0])).toEqual({ jobId: 42, migrationVersion: '0015', count: 3 });
    expect(raw.join('')).not.toContain(CANARY);
    expect(dropped()).toBe(7);
  });

  it('keeps flat lists of names and field-error paths', () => {
    const { logger, lines, dropped } = capture();
    logger.warn(
      {
        removedFields: ['tenantId', 'accountId'],
        fieldErrorPaths: ['title', { path: 'steps.0.name', code: 'REQUIRED' }],
      },
      'security.client_identity_field',
    );
    expect(context(lines()[0])).toEqual({
      removedFields: ['tenantId', 'accountId'],
      fieldErrorPaths: ['title', { path: 'steps.0.name', code: 'REQUIRED' }],
    });
    logger.warn(
      { removedFields: Array.from({ length: MAX_LOG_LIST_LENGTH + 1 }, () => 'f') },
      'security.client_identity_field',
    );
    expect(context(lines()[1])).toEqual({});
    expect(dropped()).toBe(1);
  });

  it('leaves out null and undefined values without counting them', () => {
    const { logger, lines, dropped } = capture();
    logger.info({ tenantId: undefined, commandId: null, command: 'pos.x' }, 'command.succeeded');
    expect(context(lines()[0])).toEqual({ command: 'pos.x' });
    expect(dropped()).toBe(0);
  });

  it('cannot override base fields from a log call', () => {
    const { logger, lines, dropped } = capture();
    logger.info({ service: 'spoofed', level: 'fatal', msg: CANARY }, 'command.succeeded');
    const [line] = lines();
    expect(line).toMatchObject({ service: 'procedureos-test', level: 'info' });
    expect(line?.msg).toBe('command.succeeded');
    expect(dropped()).toBe(3);
  });

  it('filters the bindings of children and grandchildren like log fields', () => {
    const { logger, raw, lines, dropped } = capture();
    const child = logger.child({ correlationId: 'c-1', accountId: ACCOUNT_ID, reqId: 'req-1' });
    expect(dropped()).toBe(2);
    child.info({ route: '/v1/commands' }, 'http.request');
    const grandchild = child.child({ tenantId: 't-1', service: 'spoofed', email: CANARY });
    expect(dropped()).toBe(4);
    grandchild.info({}, 'command.succeeded');
    grandchild.setBindings({ commandId: 'cmd-1', principal: USER });
    expect(dropped()).toBe(5);
    grandchild.info({}, 'command.succeeded');
    expect(lines().map(context)).toEqual([
      { correlationId: 'c-1', route: '/v1/commands' },
      { correlationId: 'c-1', tenantId: 't-1' },
      { correlationId: 'c-1', tenantId: 't-1', commandId: 'cmd-1' },
    ]);
    expect(lines()[1]?.service).toBe('procedureos-test');
    expect(raw.join('')).not.toContain(ACCOUNT_ID);
    expect(raw.join('')).not.toContain(CANARY);
  });

  it('keeps only the level of child options', () => {
    const { logger, raw, lines } = capture();
    const child = logger.child(
      { correlationId: 'c-1' },
      {
        level: 'warn',
        msgPrefix: `${CANARY} `,
        serializers: { correlationId: () => CANARY },
        formatters: { log: (fields) => ({ ...fields, leaked: CANARY }) },
      },
    );
    child.info({ tenantId: 't-1' }, 'command.succeeded');
    child.warn({ tenantId: 't-1', note: CANARY }, 'command.rejected');
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ msg: 'command.rejected', correlationId: 'c-1' });
    expect(context(lines()[0])).toEqual({ correlationId: 'c-1', tenantId: 't-1' });
    expect(raw.join('')).not.toContain(CANARY);
  });

  it('accepts extension fields', () => {
    const { logger, lines, dropped } = capture({ fields: { pool: 'string', port: 'number' } });
    logger.info({ pool: 'app', port: 8080 }, 'process.started');
    expect(context(lines()[0])).toEqual({ pool: 'app', port: 8080 });
    expect(dropped()).toBe(0);
  });

  it.each([
    ['a denied name', { accountId: 'string' }],
    ['a denied name in another case', { AccountID: 'string' }],
    ['a secret', { authorization: 'string' }],
    ['a base field', { service: 'string' }],
    ['a kernel field with another kind', { tenantId: 'number' }],
    ['a name that is not camelCase', { 'x-forge-oauth': 'string' }],
  ] as const)('refuses an extension field that is %s', (_name, fields) => {
    expect(() => capture({ fields })).toThrow(KernelInvariantError);
  });

  it('replaces a message that is not an event name and drops printf arguments', () => {
    const { logger, raw, lines, dropped } = capture();
    const message = `user ${ACCOUNT_ID} signed in`;
    const info: (message: string, ...values: unknown[]) => void = logger.info.bind(logger);
    // eslint-disable-next-line pos/log-literal-message -- exercises the runtime guard behind the rule
    logger.info(message);
    // eslint-disable-next-line pos/log-literal-message -- exercises the runtime guard behind the rule
    logger.info({ tenantId: 't-1' }, message);
    info('job.started', ACCOUNT_ID, CANARY);
    expect(lines().map((line) => line.msg)).toEqual([
      'log.invalid_message',
      'log.invalid_message',
      'job.started',
    ]);
    expect(raw.join('')).not.toContain(ACCOUNT_ID);
    expect(raw.join('')).not.toContain(CANARY);
    expect(dropped()).toBe(4);
  });

  it('never fails a log call when the drop counter throws', () => {
    const { logger, lines } = capture({
      onFieldsDropped: () => {
        throw new Error('metrics down');
      },
    });
    logger.info({ note: CANARY }, 'command.succeeded');
    expect(lines()).toHaveLength(1);
  });

  it('survives fields whose getters throw', () => {
    const { logger, lines, dropped } = capture();
    logger.info(
      {
        tenantId: 't-1',
        get route(): string {
          throw new Error(CANARY);
        },
      },
      'http.request',
    );
    expect(context(lines()[0])).toEqual({ tenantId: 't-1' });
    expect(dropped()).toBe(1);
  });
});

describe('the err serializer (S02-DR-120)', () => {
  function databaseError(): Error {
    return Object.assign(new Error(`duplicate key value (title)=(${CANARY})`), {
      name: 'DatabaseError',
      code: '23505',
      severity: 'ERROR',
      routine: '_bt_check_unique',
      detail: `Key (title)=(${CANARY}) already exists.`,
      hint: CANARY,
      where: CANARY,
      table: 'procedure',
      constraint: 'procedure_title_key',
      parameters: [CANARY],
    });
  }

  it('writes a database error as its name, SQLSTATE and stack frames only', () => {
    const { logger, raw, lines } = capture();
    logger.error({ err: databaseError(), commandId: 'cmd-1' }, 'command.rejected');
    const err = lines()[0]?.err as { readonly stack?: unknown };
    expect(Object.keys(err).sort()).toEqual(['name', 'sqlState', 'stack']);
    expect(err).toMatchObject({ name: 'DatabaseError', sqlState: '23505' });
    expect(err.stack).toMatch(/^DatabaseError\n\s+at /);
    expect(raw.join('')).not.toContain(CANARY);
    expect(raw.join('')).not.toContain('procedure_title_key');
  });

  it('finds the SQLSTATE down the cause chain and keeps the catalog code', () => {
    const wrapped = Object.assign(new Error(CANARY, { cause: databaseError() }), {
      name: 'KernelError',
      code: 'DEPENDENCY_UNAVAILABLE',
    });
    expect(serializeLogError(wrapped, { stack: false })).toEqual({
      name: 'KernelError',
      code: 'DEPENDENCY_UNAVAILABLE',
      sqlState: '23505',
    });
  });

  it('survives circular references in the error and its cause chain', () => {
    const { logger, raw, lines, dropped } = capture();
    const first = new Error(CANARY) as Error & { self?: unknown; context?: unknown };
    const second = new Error(CANARY, { cause: first });
    first.cause = second;
    first.self = first;
    first.context = { error: first, accountId: ACCOUNT_ID };
    logger.error({ err: first }, 'job.dead_lettered');
    expect(lines()[0]?.err).toMatchObject({ name: 'Error' });
    expect(raw.join('')).not.toContain(CANARY);
    expect(raw.join('')).not.toContain(ACCOUNT_ID);
    expect(dropped()).toBe(0);
  });

  it('writes an error passed as the first argument under err, without its message', () => {
    const { logger, raw, lines } = capture();
    // eslint-disable-next-line pos/log-literal-message -- exercises the runtime guard behind the rule
    logger.error(new TypeError(CANARY));
    const [line] = lines();
    expect(line?.msg).toBe('log.invalid_message');
    expect(line?.err).toMatchObject({ name: 'TypeError' });
    expect(raw.join('')).not.toContain(CANARY);
  });

  it('omits stack frames in prod', () => {
    const { logger, lines } = capture({ env: 'prod' });
    logger.error({ err: databaseError() }, 'command.rejected');
    expect(lines()[0]?.err).toEqual({ name: 'DatabaseError', sqlState: '23505' });
  });

  it('drops an err that is not an object and sanitizes odd names and codes', () => {
    const { logger, lines, dropped } = capture();
    logger.error({ err: CANARY }, 'job.dead_lettered');
    expect(lines()[0]?.err).toBeUndefined();
    expect(dropped()).toBe(1);
    const odd = Object.assign(new Error(CANARY), { name: `Bad ${CANARY}!`, code: `a b ${CANARY}` });
    expect(serializeLogError(odd, { stack: false })).toEqual({ name: 'Error' });
  });

  it('reads errors whose getters throw', () => {
    const hostile = new Proxy(new Error(CANARY), {
      get(): never {
        throw new Error('trap');
      },
    });
    expect(serializeLogError(hostile, { stack: true })).toEqual({ name: 'Error' });
  });
});
