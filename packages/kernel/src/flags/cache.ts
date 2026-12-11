import type { Clock, FlagValue, TenantId, TrustedContext } from '@procedureos/contracts';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { FlagDefinition, FlagRegistry } from './define-flag.js';
import { NO_FLAG_ROWS, evaluateFlag, flagRowsOf } from './evaluator.js';
import type { FlagRows } from './evaluator.js';
import type { FlagReader, FlagSnapshot } from './snapshot.js';
import { readFlags } from './store.js';

/** How long a process may use loaded flag rows without a `NOTIFY pos_flags` (E-23). */
export const FLAG_CACHE_TTL_MS = 30_000;
/** Tenants cached per key; the least recently loaded are dropped first. */
export const FLAG_CACHE_MAX_TENANTS = 10_000;

export type CachedFlagReaderOptions = {
  readonly flags: Pick<FlagRegistry, 'get'>;
  readonly db: Pick<Database, 'withReadTx'>;
  readonly clock: Clock;
  readonly ttlMs?: number;
  readonly maxTenantsPerKey?: number;
  /** `pos_flag_expired_total{key}`: an evaluation met an expired definition or row. */
  readonly onExpired?: (key: string) => void;
};

type Loaded<T> = { readonly value: T; readonly atMs: number };

type KeyEntry = {
  global: Loaded<FlagRows['global']> | undefined;
  readonly tenants: Map<TenantId, Loaded<FlagRows['tenant']>>;
};

/** A snapshot over evaluated values; reading a key it was not taken for is a code defect. */
function snapshotOf(values: ReadonlyMap<string, FlagValue>): FlagSnapshot {
  return Object.freeze({
    isEnabled(key: string): boolean {
      const value = values.get(key);
      if (value === undefined) throw new RangeError(`flag ${key} is not in this snapshot`);
      if (value.type !== 'boolean') {
        throw new KernelInvariantError('flags.not_boolean', `flag ${key} is not a boolean flag`);
      }
      return value.enabled;
    },
  });
}

/**
 * Flag evaluation with a per-process cache (S02-DR-110, design §5.13): per key, the global row and
 * up to 10,000 tenants' overrides, each used for at most 30 s. `invalidate` (called on
 * `NOTIFY pos_flags`) evicts a key at once; loads that overlap an invalidation answer their caller
 * but are not kept. A snapshot is taken once per command (S6), so a change during the command
 * never splits its behaviour.
 */
export class CachedFlagReader implements FlagReader {
  readonly #options: CachedFlagReaderOptions;
  readonly #ttlMs: number;
  readonly #maxTenants: number;
  readonly #entries = new Map<string, KeyEntry>();
  #generation = 0;

  constructor(options: CachedFlagReaderOptions) {
    this.#options = options;
    this.#ttlMs = options.ttlMs ?? FLAG_CACHE_TTL_MS;
    this.#maxTenants = options.maxTenantsPerKey ?? FLAG_CACHE_MAX_TENANTS;
  }

  async snapshot(ctx: TrustedContext, keys: readonly string[]): Promise<FlagSnapshot> {
    const definitions = [...new Set(keys)].map((key) => this.#definition(key));
    const loadedAtMs = this.#nowMs();
    const rows = new Map<string, FlagRows>();
    const stale: string[] = [];
    for (const { key } of definitions) {
      const cached = this.#cached(key, ctx.tenantId, loadedAtMs);
      if (cached === undefined) stale.push(key);
      else rows.set(key, cached);
    }
    if (stale.length > 0) {
      const generation = this.#generation;
      const loaded = await this.#options.db.withReadTx(ctx, (tx) => readFlags(tx, stale));
      for (const key of stale) {
        const found = flagRowsOf(loaded, key);
        rows.set(key, found);
        if (generation === this.#generation) this.#remember(key, ctx.tenantId, found, loadedAtMs);
      }
    }

    const now = this.#options.clock.now();
    const values = new Map<string, FlagValue>();
    for (const definition of definitions) {
      const evaluation = evaluateFlag(definition, rows.get(definition.key) ?? NO_FLAG_ROWS, now);
      if (evaluation.expired) this.#options.onExpired?.(definition.key);
      values.set(definition.key, evaluation.value);
    }
    return snapshotOf(values);
  }

  /** Evicts one key (a `NOTIFY pos_flags` payload), or every key when the listener (re)connects. */
  invalidate(key?: string): void {
    this.#generation += 1;
    if (key === undefined) this.#entries.clear();
    else this.#entries.delete(key);
  }

  #definition(key: string): FlagDefinition {
    const definition = this.#options.flags.get(key);
    if (definition === undefined) {
      throw new KernelInvariantError('flags.unknown_key', `flag ${key} is not registered`);
    }
    return definition;
  }

  #cached(key: string, tenantId: TenantId, nowMs: number): FlagRows | undefined {
    const entry = this.#entries.get(key);
    const tenant = entry?.tenants.get(tenantId);
    const global = entry?.global;
    if (tenant === undefined || global === undefined) return undefined;
    if (!this.#fresh(tenant, nowMs) || !this.#fresh(global, nowMs)) return undefined;
    return { tenant: tenant.value, global: global.value };
  }

  #fresh(loaded: Loaded<unknown>, nowMs: number): boolean {
    return nowMs - loaded.atMs < this.#ttlMs;
  }

  #remember(key: string, tenantId: TenantId, rows: FlagRows, atMs: number): void {
    let entry = this.#entries.get(key);
    if (entry === undefined) {
      entry = { global: undefined, tenants: new Map() };
      this.#entries.set(key, entry);
    }
    entry.global = { value: rows.global, atMs };
    entry.tenants.delete(tenantId);
    entry.tenants.set(tenantId, { value: rows.tenant, atMs });
    if (entry.tenants.size > this.#maxTenants) {
      const oldest = entry.tenants.keys().next();
      if (oldest.done !== true) entry.tenants.delete(oldest.value);
    }
  }

  #nowMs(): number {
    return Date.parse(this.#options.clock.now());
  }
}
