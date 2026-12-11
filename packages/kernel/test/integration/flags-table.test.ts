import type { TenantId } from '@procedureos/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import type { LoginRole } from '../../src/testing/postgres.js';

/** T02-021 step 1: `kernel.feature_flags` (S02 design §3.6), its RLS variant and notify trigger. */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');
const KEY = 'pos.x.enabled';
const ON = JSON.stringify({ type: 'boolean', enabled: true });
const OFF = JSON.stringify({ type: 'boolean', enabled: false });

const denied = { code: '42501' };
const checkViolation = { code: '23514' };
const uniqueViolation = { code: '23505' };

/** One committed transaction as `role`, bound to `tenant` when given. */
async function as<T extends pg.QueryResultRow = pg.QueryResultRow>(
  role: LoginRole,
  tenant: TenantId | null,
  text: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: tdb.postgres.url(role) });
  await client.connect();
  try {
    await client.query('BEGIN');
    if (tenant !== null) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    }
    const result = await client.query<T>(text, [...params]);
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

const INSERT = `INSERT INTO kernel.feature_flags (id, key, tenant_id, value, reason, updated_by)
  VALUES ($1, $2, $3, $4::jsonb, 'Seeded for the test', 'ops:test') RETURNING id`;

/** Inserts a row as the superuser (global rows are written by operators). */
async function seed(key: string, tenant: TenantId | null, value = ON): Promise<string> {
  const id = ids.next('ffl');
  await tdb.postgres.sql(INSERT, [id, key, tenant, value]);
  return id;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('kernel.feature_flags RLS (S02 design §3.6)', () => {
  let globalId: string;
  let overrideA: string;

  beforeAll(async () => {
    globalId = await seed(KEY, null, ON);
    overrideA = await seed(KEY, tenantA, OFF);
    await seed(KEY, tenantB, ON);
  });

  it('shows a tenant its own overrides and the global rows, never another tenant’s', async () => {
    const seen = await as<{ id: string; tenant_id: string | null }>(
      'pos_app',
      tenantA,
      'SELECT id, tenant_id FROM kernel.feature_flags ORDER BY id',
    );
    expect(seen.map((row) => row.id).sort()).toEqual([globalId, overrideA].sort());
  });

  it('keeps global rows read-only to the app', async () => {
    await expect(
      as('pos_app', tenantA, INSERT, [ids.next('ffl'), 'pos.y.enabled', null, ON]),
    ).rejects.toMatchObject(denied);
    const updated = await as(
      'pos_app',
      tenantA,
      "UPDATE kernel.feature_flags SET reason = 'changed by app' WHERE tenant_id IS NULL RETURNING id",
    );
    const deleted = await as(
      'pos_app',
      tenantA,
      'DELETE FROM kernel.feature_flags WHERE tenant_id IS NULL RETURNING id',
    );
    expect([updated, deleted]).toEqual([[], []]);
    expect(
      await tdb.postgres.sql('SELECT 1 FROM kernel.feature_flags WHERE id = $1', [globalId]),
    ).toHaveLength(1);
  });

  it('lets the app change and delete its own override, but not its identity', async () => {
    const updated = await as<{ revision: string }>(
      'pos_app',
      tenantA,
      `UPDATE kernel.feature_flags SET value = $2::jsonb, revision = revision + 1
        WHERE id = $1 RETURNING revision`,
      [overrideA, ON],
    );
    expect(updated).toEqual([{ revision: '2' }]);
    await expect(
      as(
        'pos_app',
        tenantA,
        "UPDATE kernel.feature_flags SET key = 'pos.y.enabled' WHERE id = $1",
        [overrideA],
      ),
    ).rejects.toMatchObject(denied);
    expect(
      await as('pos_app', tenantA, 'DELETE FROM kernel.feature_flags WHERE id = $1 RETURNING id', [
        overrideA,
      ]),
    ).toEqual([{ id: overrideA }]);
  });

  it('gives the app nothing without a tenant but the global rows', async () => {
    const seen = await as<{ id: string }>(
      'pos_app',
      null,
      'SELECT id FROM kernel.feature_flags WHERE key = $1',
      [KEY],
    );
    expect(seen).toEqual([{ id: globalId }]);
  });
});

describe('kernel.feature_flags constraints', () => {
  it('allows one global row and one override per tenant for each key', async () => {
    await seed('pos.unique.flag', null);
    await seed('pos.unique.flag', tenantA);
    await expect(seed('pos.unique.flag', null)).rejects.toMatchObject(uniqueViolation);
    await expect(seed('pos.unique.flag', tenantA)).rejects.toMatchObject(uniqueViolation);
  });

  it.each([
    ['a key outside pos.*', 'designer.flag', ON],
    ['a value of another type', KEY, JSON.stringify({ type: 'number', value: 1 })],
    [
      'a boolean value with extra fields',
      KEY,
      JSON.stringify({ type: 'boolean', enabled: true, x: 1 }),
    ],
    ['a malformed variant', KEY, JSON.stringify({ type: 'variant', variant: 'Two Column' })],
  ])('refuses %s', async (_name, key, value) => {
    await expect(seed(key, ids.next('tnt'), value)).rejects.toMatchObject(checkViolation);
  });
});

describe('kernel.feature_flags notifications (design §5.13)', () => {
  it('notifies pos_flags with the key on insert, update and delete, after commit', async () => {
    const received: string[] = [];
    const listener = await tdb.db.listen('app', ['pos_flags'], {
      onNotification: (_channel, payload) => received.push(payload),
      onLost: () => undefined,
    });
    try {
      const id = ids.next('ffl');
      await as('pos_app', tenantA, INSERT, [id, 'pos.notify.flag', tenantA, ON]);
      await as(
        'pos_app',
        tenantA,
        'UPDATE kernel.feature_flags SET value = $2::jsonb WHERE id = $1',
        [id, OFF],
      );
      await as('pos_app', tenantA, 'DELETE FROM kernel.feature_flags WHERE id = $1', [id]);
      // Rolled back: nothing is sent.
      const client = new pg.Client({ connectionString: tdb.postgres.url('pos_app') });
      await client.connect();
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantA]);
      await client.query(INSERT, [ids.next('ffl'), 'pos.rolledback.flag', tenantA, ON]);
      await client.query('ROLLBACK');
      await client.end();
      await expect.poll(() => received.length).toBe(3);
      expect(received).toEqual(['pos.notify.flag', 'pos.notify.flag', 'pos.notify.flag']);
    } finally {
      await listener.close();
    }
  });
});
