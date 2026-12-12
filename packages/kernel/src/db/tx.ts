import type pg from 'pg';
import { parseId } from '@procedureos/contracts';
import type { TenantId, TrustedContext, Tx, UnboundContext } from '@procedureos/contracts';
import { principalRef } from '../context/principal-ref.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import { openListener } from './listen.js';
import type { NotificationHandlers, NotificationListener } from './listen.js';
import { createPools, listenerOptions, readCaCert } from './pools.js';
import type { PoolErrorHandler, PoolName, Pools, PoolsConfig } from './pools.js';

/**
 * Transaction helpers (S02-DR-017, S02-DR-051): the only ways to reach the database. Every
 * transaction starts by setting its tenant, correlation and principal plus local timeouts; the
 * settings vanish at commit or rollback, so a pooled connection never carries a tenant forward.
 */

export const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;
export const MAX_STATEMENT_TIMEOUT_MS = 30_000;
export const LOCK_TIMEOUT = '2s';

/** Serialization failure and deadlock: safe to retry the whole transaction. */
export const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set(['40001', '40P01']);

export type Isolation = 'READ_COMMITTED' | 'SERIALIZABLE';

export type TxOptions = {
  readonly isolation?: Isolation;
  /** `statement_timeout` in ms; default 5,000, max 30,000. */
  readonly timeoutMs?: number;
  /** Extra attempts after `40001`/`40P01`, with 10–100 ms full-jitter backoff; default 0. */
  readonly retries?: number;
  readonly onRetry?: (attempt: number, error: unknown) => void;
  /**
   * Ends the transaction when aborted (job timeouts): the callback's promise is abandoned, the
   * transaction rejects with the signal's reason and its connection is closed rather than waiting
   * for a statement still running, so it returns to the pool at once.
   */
  readonly signal?: AbortSignal;
};

export type ReadTxOptions = {
  readonly timeoutMs?: number;
  /** As {@link TxOptions.signal}: a caller that stops waiting gets the connection back at once. */
  readonly signal?: AbortSignal;
};

export type KernelTxOptions = {
  readonly isolation?: Isolation;
  readonly timeoutMs?: number;
  /** As {@link TxOptions.signal}. */
  readonly signal?: AbortSignal;
};

/** Lifecycle-only transaction before a tenant exists (PA-S02-05). */
export interface UnboundTx {
  /** Sets `app.tenant_id` for the rest of the transaction; callable once. */
  bindTenant(tenantId: TenantId): Promise<Tx>;
}

/** The request context of a provisioning transaction: everything but the tenant, not yet known. */
export type ProvisioningContext = Omit<TrustedContext, 'tenantId'>;

/**
 * Tenant resolution and lazy provisioning for a verified FIT (S03-DR-005). Before `bindTenant`,
 * RLS shows the transaction no tenant rows; `unbound` exists for the tenancy resolver functions
 * (`SECURITY DEFINER`), which look up and create tenants and installations. Both handles share one
 * connection, so after `bindTenant` `unbound` sees the tenant too.
 */
export interface ProvisioningTx extends UnboundTx {
  readonly unbound: Tx;
}

type TxState = {
  readonly client: pg.PoolClient;
  readonly pool: PoolName;
  /** The tenant this transaction is bound to; `undefined` on kernel and unbound transactions. */
  tenantId: TenantId | undefined;
  /** Aggregates locked in this transaction, as `aggregate:id` (S02-DR-021). */
  readonly locks: Set<string>;
  /** Request context of tenant, lifecycle and provisioning transactions; `undefined` on kernel transactions. */
  readonly context: TrustedContext | UnboundContext | ProvisioningContext | undefined;
  open: boolean;
};

class TxHandle {
  toString(): string {
    return '[Tx]';
  }
}

/** What a {@link Database} owns: its pools and its open LISTEN sessions. */
type DatabaseState = {
  readonly pools: Pools;
  readonly listenerConfig: (pool: PoolName) => pg.ClientConfig;
  readonly listeners: Set<NotificationListener>;
  ended: boolean;
};

const txStates = new WeakMap<object, TxState>();
const databaseStates = new WeakMap<Database, DatabaseState>();

function openState(tx: Tx): TxState {
  const state = txStates.get(tx);
  if (state === undefined) throw new KernelInvariantError('tx.unknown', 'not a kernel transaction');
  if (!state.open) throw new KernelInvariantError('tx.closed', 'transaction already finished');
  return state;
}

/** Kernel-internal: the connection behind an open transaction. */
export function txClient(tx: Tx): pg.PoolClient {
  return openState(tx).client;
}

/** Kernel-internal: the tenant a transaction is bound to (the app-side predicate, S02-DR-054). */
export function txTenant(tx: Tx): TenantId {
  const { tenantId } = openState(tx);
  if (tenantId === undefined) {
    throw new KernelInvariantError('tx.no_tenant', 'transaction is not bound to a tenant');
  }
  return tenantId;
}

/** Kernel-internal: the tenant a transaction is bound to, or `undefined` (kernel, unbound). */
export function txBoundTenant(tx: Tx): TenantId | undefined {
  return openState(tx).tenantId;
}

/** Kernel-internal: the context the transaction was opened with (audit, S02-DR-071). */
export function txContext(
  tx: Tx,
): TrustedContext | UnboundContext | ProvisioningContext | undefined {
  return openState(tx).context;
}

/** Kernel-internal: records that `aggregate:id` was locked in this transaction. */
export function markLocked(tx: Tx, aggregate: string, id: string): void {
  openState(tx).locks.add(`${aggregate}:${id}`);
}

/** Kernel-internal: whether `aggregate:id` was locked in this transaction (S02-DR-021). */
export function isLocked(tx: Tx, aggregate: string, id: string): boolean {
  return openState(tx).locks.has(`${aggregate}:${id}`);
}

let savepoints = 0;

/**
 * Kernel-internal: runs `fn` inside a `SAVEPOINT` of the open tenant transaction `tx` (joined
 * dispatch, S02 design §5.3). `fn` gets a handle on the same connection and tenant that acts as
 * `ctx`, so audit rows and events written through it carry that request's principal and
 * correlation. Success releases the savepoint and keeps the locks taken inside it; a failure rolls
 * back to it, leaving the outer transaction usable, and rethrows.
 */
export async function withSavepoint<T>(
  tx: Tx,
  ctx: TrustedContext,
  fn: (joined: Tx) => Promise<T>,
): Promise<T> {
  const outer = openState(tx);
  if (outer.tenantId === undefined || outer.tenantId !== ctx.tenantId) {
    throw new KernelInvariantError(
      'tx.savepoint_tenant',
      'a savepoint runs in a transaction bound to its tenant',
    );
  }
  savepoints += 1;
  const name = `cmd_${String(savepoints)}`;
  const inner: TxState = {
    client: outer.client,
    pool: outer.pool,
    tenantId: outer.tenantId,
    locks: new Set(outer.locks),
    context: ctx,
    open: true,
  };
  await outer.client.query(`SAVEPOINT ${name}`);
  try {
    const result = await fn(handleFor(inner));
    await outer.client.query(`RELEASE SAVEPOINT ${name}`);
    for (const lock of inner.locks) outer.locks.add(lock);
    return result;
  } catch (error) {
    try {
      await outer.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await outer.client.query(`RELEASE SAVEPOINT ${name}`);
    } catch {
      // The connection or the outer transaction failed; its owner rolls it back.
    }
    throw error;
  } finally {
    inner.open = false;
  }
}

/** Kernel-internal: which pool a transaction runs on. */
export function txPool(tx: Tx): PoolName {
  const state = txStates.get(tx);
  if (state === undefined) throw new KernelInvariantError('tx.unknown', 'not a kernel transaction');
  return state.pool;
}

export type DatabaseOptions = {
  /** Errors from idle pooled connections; telemetry logs them. */
  readonly onPoolError?: PoolErrorHandler;
};

/** The process database: owns the `app` and `kernel` pools (S02-DR-050). */
export class Database {
  constructor(config: PoolsConfig, options: DatabaseOptions = {}) {
    const ca = readCaCert(config);
    databaseStates.set(this, {
      pools: createPools(config, options.onPoolError ?? (() => undefined), ca),
      listenerConfig: (pool) => listenerOptions(pool, config, ca),
      listeners: new Set(),
      ended: false,
    });
  }

  /** Read-write tenant transaction on the app pool. */
  async withTenantTx<T>(
    ctx: TrustedContext,
    opts: TxOptions,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const retries = opts.retries ?? 0;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await runTx(
          pools(this).app,
          'app',
          { tenantId: ctx.tenantId, context: ctx },
          beginStatement(opts.isolation, false),
          [...contextSettings(ctx.tenantId, ctx), ...timeoutSettings(opts.timeoutMs)],
          (state) => fn(handleFor(state)),
          opts.signal,
        );
      } catch (error) {
        if (attempt > retries || !isRetryable(error) || opts.signal?.aborted === true) throw error;
        opts.onRetry?.(attempt, error);
        await sleep(10 + Math.floor(Math.random() * 91));
      }
    }
  }

  /** Read-only tenant transaction on the app pool; writes fail with `25006`. */
  async withReadTx<T>(
    ctx: TrustedContext,
    fn: (tx: Tx) => Promise<T>,
    opts: ReadTxOptions = {},
  ): Promise<T> {
    return runTx(
      pools(this).app,
      'app',
      { tenantId: ctx.tenantId, context: ctx },
      beginStatement('READ_COMMITTED', true),
      [...contextSettings(ctx.tenantId, ctx), ...timeoutSettings(opts.timeoutMs)],
      (state) => fn(handleFor(state)),
      opts.signal,
    );
  }

  /**
   * Lifecycle transaction with no tenant (PA-S02-05): it sees no tenant rows until `bindTenant`,
   * which the lifecycle handler calls once it knows the tenant. Before that, `utx.unbound` reaches
   * the tenancy resolver functions only (`SECURITY DEFINER`), through which S03 finds or creates
   * the tenant of the event's installation in the same transaction (T02-038).
   */
  async withUnboundTx<T>(ctx: UnboundContext, fn: (utx: ProvisioningTx) => Promise<T>): Promise<T> {
    if ((ctx.surface as string) !== 'LIFECYCLE') {
      throw new KernelInvariantError(
        'tx.unbound_surface',
        'unbound transactions are lifecycle-only',
      );
    }
    return runTx(
      pools(this).app,
      'app',
      { tenantId: undefined, context: ctx },
      beginStatement('READ_COMMITTED', false),
      [...contextSettings('', ctx), ...timeoutSettings(undefined)],
      (state) => fn({ unbound: handleFor(state), bindTenant: tenantBinder(state) }),
    );
  }

  /** Tenant resolution and lazy provisioning for a verified request (see {@link ProvisioningTx}). */
  async withProvisioningTx<T>(
    ctx: ProvisioningContext,
    fn: (ptx: ProvisioningTx) => Promise<T>,
  ): Promise<T> {
    return runTx(
      pools(this).app,
      'app',
      { tenantId: undefined, context: ctx },
      beginStatement('READ_COMMITTED', false),
      [...contextSettings('', ctx), ...timeoutSettings(undefined)],
      (state) => fn({ unbound: handleFor(state), bindTenant: tenantBinder(state) }),
    );
  }

  /** Readiness probe (S02-DR-125): `SELECT 1` on one pool. Callers bound the wait. */
  async ping(pool: PoolName): Promise<void> {
    await pools(this)[pool].query('SELECT 1');
  }

  /** Newest applied migration file stem (e.g. `0002_kernel_audit`); `null` before any. */
  async migrationHead(): Promise<string | null> {
    const result = await pools(this).kernel.query<{ name: string }>(
      'SELECT name FROM kernel.schema_migrations ORDER BY version DESC LIMIT 1',
    );
    return result.rows[0]?.name ?? null;
  }

  /**
   * A dedicated LISTEN session on `channels` (S02-DR-081, S02-DR-158): its own connection outside
   * the pools, as the pool's role. It runs no statement but `LISTEN` and only delivers
   * notifications. Resolves once listening; after `onLost` the caller listens again and must
   * assume it missed notifications in between. `end()` closes the sessions still open.
   */
  async listen(
    pool: PoolName,
    channels: readonly string[],
    handlers: NotificationHandlers,
  ): Promise<NotificationListener> {
    const state = stateOf(this);
    const ended = () => new KernelInvariantError('db.ended', 'the database was ended');
    if (state.ended) throw ended();
    const listener = await openListener(
      state.listenerConfig(pool),
      channels,
      handlers,
      state.listeners,
    );
    // `end()` ran while it connected and could not close it.
    if (stateOf(this).ended) {
      await listener.close();
      throw ended();
    }
    return listener;
  }

  async end(): Promise<void> {
    const state = stateOf(this);
    state.ended = true;
    const { app, kernel } = state.pools;
    await Promise.all([
      app.end(),
      kernel.end(),
      ...[...state.listeners].map((listener) => listener.close()),
    ]);
  }
}

/**
 * Kernel-internal transaction on the kernel pool (publisher, purges, sweeper). Not exported from
 * the package: `pos_kernel` reaches kernel tables only, through their `kernel_all` policies.
 */
export async function withKernelTx<T>(
  db: Database,
  fn: (tx: Tx) => Promise<T>,
  opts: KernelTxOptions = {},
): Promise<T> {
  return runTx(
    pools(db).kernel,
    'kernel',
    { tenantId: undefined, context: undefined },
    beginStatement(opts.isolation, false),
    timeoutSettings(opts.timeoutMs),
    (state) => fn(handleFor(state)),
    opts.signal,
  );
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** The reason an aborted signal carries, as an `Error`. */
export function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('aborted', { cause: reason });
}

/**
 * Kernel-internal: `work`, or a rejection with the signal's reason as soon as `signal` aborts.
 * `work` keeps running unobserved; its later rejection is swallowed.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortReason(signal));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('rejected', { cause: error }));
      },
    );
  });
}

export function isRetryable(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    RETRYABLE_SQLSTATES.has(error.code)
  );
}

function stateOf(db: Database): DatabaseState {
  const found = databaseStates.get(db);
  if (found === undefined) throw new KernelInvariantError('db.unknown', 'not a kernel database');
  return found;
}

function pools(db: Database): Pools {
  return stateOf(db).pools;
}

function handleFor(state: TxState): Tx {
  const handle = new TxHandle();
  txStates.set(handle, state);
  return handle as unknown as Tx;
}

/** `bindTenant` of unbound transactions: sets `app.tenant_id` once, for the rest of the transaction. */
function tenantBinder(state: TxState): (tenantId: TenantId) => Promise<Tx> {
  let bound = false;
  return async (tenantId) => {
    if (bound) {
      throw new KernelInvariantError('tx.bind_tenant_twice', 'bindTenant called twice');
    }
    if (!parseId(tenantId, 'tnt').ok) {
      throw new KernelInvariantError('tx.invalid_tenant_id', 'bindTenant needs a tenant ID');
    }
    bound = true;
    const tx = handleFor(state);
    await txClient(tx).query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    state.tenantId = tenantId;
    return tx;
  };
}

function beginStatement(isolation: Isolation | undefined, readOnly: boolean): string {
  const level = isolation === 'SERIALIZABLE' ? 'SERIALIZABLE' : 'READ COMMITTED';
  return `BEGIN ISOLATION LEVEL ${level}${readOnly ? ' READ ONLY' : ''}`;
}

type Setting = readonly [name: string, value: string];

function contextSettings(
  tenantId: string,
  ctx: Pick<TrustedContext, 'correlationId' | 'principal'>,
): Setting[] {
  return [
    ['app.tenant_id', tenantId],
    ['app.correlation_id', ctx.correlationId],
    ['app.principal', principalRef(ctx.principal)],
  ];
}

function timeoutSettings(timeoutMs: number | undefined): Setting[] {
  const ms = timeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
  if (!Number.isInteger(ms) || ms < 1 || ms > MAX_STATEMENT_TIMEOUT_MS) {
    throw new KernelInvariantError('tx.timeout_out_of_range', 'statement timeout out of range');
  }
  return [
    ['statement_timeout', String(ms)],
    ['lock_timeout', LOCK_TIMEOUT],
  ];
}

async function runTx<T>(
  pool: pg.Pool,
  name: PoolName,
  bound: Pick<TxState, 'tenantId' | 'context'>,
  begin: string,
  settings: readonly Setting[],
  fn: (state: TxState) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal !== undefined && isAborted(signal)) throw abortReason(signal);
  const client = await acquire(pool, name);
  const state: TxState = { client, pool: name, ...bound, locks: new Set(), open: true };
  let broken = false;
  try {
    await client.query(begin);
    await client.query(
      `SELECT ${settings.map((_, i) => `set_config($${String(2 * i + 1)}, $${String(2 * i + 2)}, true)`).join(', ')}`,
      settings.flat(),
    );
    const result = await untilAborted(fn(state), signal);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    if (isAborted(signal)) {
      // A statement may still be running: closing the connection rolls the transaction back
      // without queueing ROLLBACK behind it.
      broken = true;
      throw error;
    }
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    state.open = false;
    client.release(broken);
  }
}

async function acquire(pool: pg.Pool, name: PoolName): Promise<pg.PoolClient> {
  try {
    return await pool.connect();
  } catch (cause) {
    throw new KernelError('DEPENDENCY_UNAVAILABLE', `${name} pool: no connection available`, {
      cause,
    });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
