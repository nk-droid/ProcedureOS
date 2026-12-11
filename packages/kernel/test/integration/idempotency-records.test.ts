import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import type { LoginRole } from '../../src/testing/postgres.js';

/** T02-017 step 1: `kernel.idempotency_records` complete-once and completeness triggers (§3.1). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenant = ids.next('tnt');
const immutable = { code: 'P0001', message: 'POS_IMMUTABLE_ROW' };
const incomplete = { code: 'P0001', message: 'POS_IDEMPOTENCY_INCOMPLETE' };

type Row = Record<string, unknown>;

const placeholder = (overrides: Row = {}): Row => ({
  tenant_id: tenant,
  principal_key: 'USER:557058:test',
  command: 'createProcedure',
  idempotency_key: `key-${ids.next('cor').slice(4)}`,
  request_hash: `sha256:${'a'.repeat(64)}`,
  command_id: ids.next('cor').slice(4),
  correlation_id: ids.next('cor'),
  expires_at: new Date(Date.now() + 7 * 86_400_000),
  ...overrides,
});

const COMPLETE =
  'UPDATE kernel.idempotency_records SET response_status = 200, response_body = \'{"ok":true}\', response_bytes = 11 WHERE idempotency_key = $1';

/** Runs `statements` as `role` in one transaction bound to the tenant, then commits. */
async function inTx(
  role: LoginRole,
  statements: readonly (readonly [string, readonly unknown[]])[],
): Promise<void> {
  const client = new pg.Client({ connectionString: tdb.postgres.url(role) });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    for (const [text, params] of statements) await client.query(text, [...params]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

function insertSql(row: Row): readonly [string, readonly unknown[]] {
  const columns = Object.keys(row);
  const values = columns.map((_, i) => `$${String(i + 1)}`).join(', ');
  return [
    `INSERT INTO kernel.idempotency_records (${columns.join(', ')}) VALUES (${values})`,
    Object.values(row),
  ];
}

async function stored(key: unknown): Promise<Row[]> {
  return tdb.postgres.sql<Row>(
    'SELECT response_status, response_bytes FROM kernel.idempotency_records WHERE idempotency_key = $1',
    [key],
  );
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('kernel.idempotency_records', () => {
  it('commits a placeholder completed in the same transaction', async () => {
    const row = placeholder();
    await inTx('pos_app', [insertSql(row), [COMPLETE, [row['idempotency_key']]]]);
    expect(await stored(row['idempotency_key'])).toEqual([
      { response_status: 200, response_bytes: 11 },
    ]);
  });

  it('refuses to commit a placeholder without a response (S02-DR-043)', async () => {
    const row = placeholder();
    await expect(inTx('pos_app', [insertSql(row)])).rejects.toMatchObject(incomplete);
    expect(await stored(row['idempotency_key'])).toEqual([]);
  });

  it('completes a placeholder only once', async () => {
    const row = placeholder();
    const key = row['idempotency_key'];
    await inTx('pos_app', [insertSql(row), [COMPLETE, [key]]]);
    await expect(inTx('pos_app', [[COMPLETE, [key]]])).rejects.toMatchObject(immutable);
  });

  it('refuses changes to anything but the response', async () => {
    const row = placeholder();
    const key = row['idempotency_key'];
    const rehash = `UPDATE kernel.idempotency_records
                       SET request_hash = 'sha256:${'b'.repeat(64)}', response_status = 200,
                           response_body = '{}', response_bytes = 2
                     WHERE idempotency_key = $1`;
    await expect(inTx('pos_app', [insertSql(row), [rehash, [key]]])).rejects.toMatchObject(
      immutable,
    );
    const clear =
      'UPDATE kernel.idempotency_records SET response_bytes = 0 WHERE idempotency_key = $1';
    await expect(inTx('pos_app', [insertSql(row), [clear, [key]]])).rejects.toMatchObject(
      immutable,
    );
  });

  it('ties expiry to retention and the response columns together', async () => {
    const permanent = placeholder({ retention: 'PERMANENT' });
    await expect(inTx('pos_app', [insertSql(permanent)])).rejects.toMatchObject({
      code: '23514',
      constraint: 'idempotency_expiry_ck',
    });
    await expect(
      inTx('pos_app', [insertSql(placeholder({ response_status: 200 }))]),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'idempotency_response_ck',
    });
  });

  it('lets pos_app read and write but not delete, and pos_kernel purge but not write', async () => {
    const row = placeholder();
    const key = row['idempotency_key'];
    await inTx('pos_app', [insertSql(row), [COMPLETE, [key]]]);
    const remove = [
      'DELETE FROM kernel.idempotency_records WHERE idempotency_key = $1',
      [key],
    ] as const;
    await expect(inTx('pos_app', [remove])).rejects.toMatchObject({ code: '42501' });
    await expect(inTx('pos_kernel', [insertSql(placeholder())])).rejects.toMatchObject({
      code: '42501',
    });
    await inTx('pos_kernel', [remove]);
    expect(await stored(key)).toEqual([]);
  });
});
