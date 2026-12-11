import type { Instant, TenantId } from '@procedureos/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CachedFlagReader, FLAG_CACHE_TTL_MS } from '../../src/flags/cache.js';
import { FlagRegistry, defineFlag } from '../../src/flags/define-flag.js';
import { FlagChangeListener } from '../../src/flags/listener.js';
import type { FlagListenerEvent } from '../../src/flags/listener.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { FixedClock } from '../../src/testing/clock.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/**
 * T02-021 step 2: flag evaluation on the migrated schema — tenant → global → default under RLS,
 * the 30 s cache, `NOTIFY pos_flags` eviction and its loss (E-23), expired flags.
 */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');
const KEY = 'pos.x.enabled';
const flags = new FlagRegistry()
  .register(
    defineFlag({
      key: KEY,
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'Example flag',
    }),
  )
  .seal();

let clock: FixedClock;
let expired: string[];
let reader: CachedFlagReader;

const ctx = (tenantId: TenantId) => trustedContext({ tenantId, correlationId: ids.next('cor') });
const enabled = async (tenantId: TenantId) =>
  (await reader.snapshot(ctx(tenantId), [KEY])).isEnabled(KEY);

/** Writes a row as an operator would (superuser); `null` deletes it. */
async function put(
  tenant: TenantId | null,
  value: boolean | null,
  expiresAt: Instant | null = null,
): Promise<void> {
  await tdb.postgres.sql(
    'DELETE FROM kernel.feature_flags WHERE key = $1 AND tenant_id IS NOT DISTINCT FROM $2',
    [KEY, tenant],
  );
  if (value === null) return;
  await tdb.postgres.sql(
    `INSERT INTO kernel.feature_flags (id, key, tenant_id, value, reason, updated_by, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, 'Set by the test', 'ops:test', $5)`,
    [ids.next('ffl'), KEY, tenant, JSON.stringify({ type: 'boolean', enabled: value }), expiresAt],
  );
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.postgres.sql('DELETE FROM kernel.feature_flags');
  clock = new FixedClock('2026-12-11T10:00:00.000Z');
  expired = [];
  reader = new CachedFlagReader({
    flags,
    db: tdb.db,
    clock,
    onExpired: (key) => expired.push(key),
  });
});

describe('flag evaluation (S02-DR-110)', () => {
  it('takes the tenant override, then the global row, then the default', async () => {
    expect([await enabled(tenantA), await enabled(tenantB)]).toEqual([false, false]);
    await put(null, true);
    await put(tenantA, false);
    reader.invalidate();
    // Tenant B never sees tenant A's override (RLS and the repeated tenant predicate).
    expect([await enabled(tenantA), await enabled(tenantB)]).toEqual([false, true]);
  });

  it('falls through an expired override and counts it', async () => {
    await put(null, true);
    await put(tenantA, false, clock.now());
    expect(await enabled(tenantA)).toBe(true);
    expect(expired).toEqual([KEY]);
  });
});

describe('flag cache (design §5.13)', () => {
  it('without notifications, serves a change within the 30 s TTL (E-23)', async () => {
    expect(await enabled(tenantA)).toBe(false);
    await put(null, true);
    clock.advance(FLAG_CACHE_TTL_MS - 1);
    expect(await enabled(tenantA)).toBe(false);
    clock.advance(1);
    expect(await enabled(tenantA)).toBe(true);
  });

  it('evicts a key as soon as its change commits, and flushes on reconnect', async () => {
    const events: FlagListenerEvent[] = [];
    const listener = new FlagChangeListener({
      db: tdb.db,
      cache: reader,
      onEvent: (event) => events.push(event),
      retryDelayMs: () => 300,
    });
    await listener.start();
    try {
      expect(await enabled(tenantA)).toBe(false);
      await put(tenantA, true);
      await expect.poll(() => enabled(tenantA)).toBe(true);
      expect(events).toContainEqual({ type: 'changed', key: KEY });

      // Lose the session: a change made meanwhile is never notified, so the reconnect flushes.
      await tdb.postgres.sql(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE query LIKE 'LISTEN pos_flags%' AND pid <> pg_backend_pid()`,
      );
      await expect.poll(() => events.some((e) => e.type === 'lost')).toBe(true);
      await put(tenantA, false);
      await expect.poll(() => listener.listening).toBe(true);
      expect(events.at(-1)).toEqual({ type: 'listening', reconnected: true });
      expect(await enabled(tenantA)).toBe(false);
    } finally {
      await listener.close();
    }
  });
});
