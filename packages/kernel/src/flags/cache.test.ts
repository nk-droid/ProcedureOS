import type { FlagValue, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FixedClock } from '../testing/clock.js';
import { trustedContext } from '../testing/context.js';
import { CachedFlagReader, FLAG_CACHE_TTL_MS } from './cache.js';
import { FlagRegistry, defineFlag } from './define-flag.js';
import type { StoredFlag } from './evaluator.js';
import { readFlags } from './store.js';

vi.mock('./store.js', () => ({ readFlags: vi.fn() }));

const TENANT_A = 'tnt_01JF0000000000000000000001' as TenantId;
const TENANT_B = 'tnt_01JF0000000000000000000002' as TenantId;
const TX = {} as Tx;

const gate = defineFlag({
  key: 'pos.x.enabled',
  type: 'boolean',
  default: false,
  owner: 'S02',
  description: 'Example flag',
});
const other = defineFlag({
  key: 'pos.y.enabled',
  type: 'boolean',
  default: true,
  owner: 'S02',
  description: 'Another flag',
});
const layout = defineFlag({
  key: 'pos.runtime.stepLayout',
  type: 'variant',
  variants: ['compact', 'two-column'],
  default: 'compact',
  owner: 'S10',
  description: 'Layout of the step screen',
});
const flags = new FlagRegistry().register(gate).register(other).register(layout).seal();

const on = (enabled: boolean): FlagValue => ({ type: 'boolean', enabled });

/** The rows the database holds now; `readFlags` returns those of the requested keys. */
let table: StoredFlag[];
let clock: FixedClock;
let reads: { tenantId: TenantId; keys: readonly string[] }[];
let expired: string[];
let reader: CachedFlagReader;

function store(key: string, tenantId: TenantId | null, value: FlagValue): void {
  table = table.filter((row) => !(row.key === key && row.tenantId === tenantId));
  table.push({
    id: `ffl_01JF0000000000000000000${String(table.length).padStart(3, '0')}` as StoredFlag['id'],
    key,
    tenantId,
    value,
    revision: 1,
    expiresAt: null,
  });
}

const ctx = (tenantId: TenantId): TrustedContext => trustedContext({ tenantId });
const enabled = async (tenantId: TenantId, key = gate.key) =>
  (await reader.snapshot(ctx(tenantId), [key])).isEnabled(key);

/** `Database.withReadTx` on no database: remembers the tenant the read is for. */
let current = TENANT_A;
const db = {
  withReadTx: <T>(c: TrustedContext, fn: (tx: Tx) => Promise<T>): Promise<T> => {
    current = c.tenantId;
    return fn(TX);
  },
};

beforeEach(() => {
  table = [];
  reads = [];
  expired = [];
  clock = new FixedClock('2026-12-11T10:00:00.000Z');
  vi.mocked(readFlags).mockImplementation((_tx, keys) => {
    const tenantId = current;
    reads.push({ tenantId, keys: [...keys] });
    return Promise.resolve(
      table.filter(
        (row) => keys.includes(row.key) && (row.tenantId === null || row.tenantId === tenantId),
      ),
    );
  });
  reader = new CachedFlagReader({ flags, db, clock, onExpired: (key) => expired.push(key) });
});

describe('CachedFlagReader (S02-DR-110, design §5.13)', () => {
  it('evaluates tenant → global → default for each tenant', async () => {
    store(gate.key, null, on(true));
    store(gate.key, TENANT_A, on(false));
    expect(await enabled(TENANT_A)).toBe(false);
    expect(await enabled(TENANT_B)).toBe(true);
    expect(await enabled(TENANT_A, other.key)).toBe(true);
  });

  it('reads the database once per tenant and key within the TTL', async () => {
    store(gate.key, TENANT_A, on(true));
    expect(await enabled(TENANT_A)).toBe(true);
    store(gate.key, TENANT_A, on(false));
    clock.advance(FLAG_CACHE_TTL_MS - 1);
    expect(await enabled(TENANT_A)).toBe(true);
    expect(reads).toHaveLength(1);

    // E-23: without a notification, the change shows within 30 s.
    clock.advance(1);
    expect(await enabled(TENANT_A)).toBe(false);
    expect(reads).toHaveLength(2);
  });

  it('loads only the keys it does not hold, in one read', async () => {
    await reader.snapshot(ctx(TENANT_A), [gate.key]);
    const snapshot = await reader.snapshot(ctx(TENANT_A), [gate.key, other.key, other.key]);
    expect([snapshot.isEnabled(gate.key), snapshot.isEnabled(other.key)]).toEqual([false, true]);
    expect(reads.map((r) => r.keys)).toEqual([[gate.key], [other.key]]);
  });

  it('evicts a key on invalidate, and everything without one', async () => {
    await reader.snapshot(ctx(TENANT_A), [gate.key, other.key]);
    store(gate.key, null, on(true));
    store(other.key, null, on(false));
    reader.invalidate(gate.key);
    const after = await reader.snapshot(ctx(TENANT_A), [gate.key, other.key]);
    expect([after.isEnabled(gate.key), after.isEnabled(other.key)]).toEqual([true, true]);

    reader.invalidate();
    expect(await enabled(TENANT_A, other.key)).toBe(false);
  });

  it('does not keep a load that overlapped an invalidation', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(readFlags).mockImplementationOnce(async () => {
      await held;
      return [];
    });
    const loading = enabled(TENANT_A);
    store(gate.key, TENANT_A, on(true));
    reader.invalidate(gate.key);
    release();
    // The overlapping load answers its caller with what it read…
    expect(await loading).toBe(false);
    // …but the next snapshot reads again.
    expect(await enabled(TENANT_A)).toBe(true);
  });

  it('counts evaluations of expired flags and serves their default', async () => {
    const expiring = defineFlag({
      key: 'pos.z.enabled',
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'A finished rollout',
      expiresAt: clock.now(),
    });
    const withExpiring = new CachedFlagReader({
      flags: new FlagRegistry().register(expiring).seal(),
      db,
      clock,
      onExpired: (key) => expired.push(key),
    });
    store(expiring.key, null, on(true));
    const snapshot = await withExpiring.snapshot(ctx(TENANT_A), [expiring.key]);
    expect(snapshot.isEnabled(expiring.key)).toBe(false);
    expect(expired).toEqual(['pos.z.enabled']);
  });

  it('fails closed on keys that are not registered or not in the snapshot', async () => {
    await expect(reader.snapshot(ctx(TENANT_A), ['pos.unknown.flag'])).rejects.toMatchObject({
      invariant: 'flags.unknown_key',
    });
    const snapshot = await reader.snapshot(ctx(TENANT_A), [gate.key, layout.key]);
    expect(() => snapshot.isEnabled(other.key)).toThrow(RangeError);
    expect(() => snapshot.isEnabled(layout.key)).toThrow(/not a boolean flag/);
  });

  it('drops the oldest tenant of a key beyond the cap', async () => {
    const capped = new CachedFlagReader({ flags, db, clock, maxTenantsPerKey: 1 });
    await capped.snapshot(ctx(TENANT_A), [gate.key]);
    await capped.snapshot(ctx(TENANT_B), [gate.key]);
    await capped.snapshot(ctx(TENANT_B), [gate.key]);
    await capped.snapshot(ctx(TENANT_A), [gate.key]);
    expect(reads.map((r) => r.tenantId)).toEqual([TENANT_A, TENANT_B, TENANT_A]);
  });
});
