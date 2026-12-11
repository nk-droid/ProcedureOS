import type { TenantId } from '@procedureos/contracts';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import type { LoginRole } from '../../src/testing/postgres.js';

/** T02-035 step 1: `kernel.dead_letter_items` and its two functions (migration 0016). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');
const FINGERPRINT = `sha256:${'0'.repeat(64)}`;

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

type Item = {
  tenant: TenantId | null;
  sourceKind?: string;
  consumerKey?: string | null;
  outboxEventId?: string | null;
  inboundEventId?: string | null;
  status?: string;
};

const INSERT = `INSERT INTO kernel.dead_letter_items
    (id, tenant_id, source_kind, task, consumer_key, job_key, outbox_event_id, inbound_event_id,
     original_payload, attempts, first_failed_at, last_failed_at, last_error_code, last_error_class,
     error_fingerprint, status, correlation_id)
  VALUES ($1, $2, $3, 'integration.dispatch', $4, 'ijb_probe', $5, $6, '{"data":{}}'::jsonb, 10,
          now(), now(), 'DEPENDENCY_UNAVAILABLE', 'TRANSIENT', $7, $8, $9)
  RETURNING id`;

const params = (item: Item, id = ids.next('dlq')) => [
  id,
  item.tenant,
  item.sourceKind ?? 'JOB',
  item.consumerKey ?? null,
  item.outboxEventId ?? null,
  item.inboundEventId ?? null,
  FINGERPRINT,
  item.status ?? 'OPEN',
  ids.next('cor'),
];

/** Inserts an item as pos_kernel (the publisher and platform jobs record items as pos_kernel). */
async function seed(item: Item): Promise<string> {
  const id = ids.next('dlq');
  await as('pos_kernel', null, INSERT, params(item, id));
  return id;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.postgres.sql('DELETE FROM kernel.dead_letter_items');
});

describe('kernel.dead_letter_items RLS (S02 design §3.5, PA-S02-16)', () => {
  it('shows a tenant its own items and never platform items or another tenant’s', async () => {
    const mine = await seed({ tenant: tenantA });
    await seed({ tenant: tenantB });
    await seed({ tenant: null });

    const seen = await as<{ id: string }>(
      'pos_app',
      tenantA,
      'SELECT id FROM kernel.dead_letter_items',
    );
    expect(seen).toEqual([{ id: mine }]);
    expect(await as('pos_app', null, 'SELECT id FROM kernel.dead_letter_items')).toEqual([]);
    expect(await as('pos_kernel', null, 'SELECT id FROM kernel.dead_letter_items')).toHaveLength(3);
  });

  it('refuses a platform item and another tenant’s item from the app', async () => {
    await expect(as('pos_app', tenantA, INSERT, params({ tenant: null }))).rejects.toMatchObject(
      denied,
    );
    await expect(as('pos_app', tenantA, INSERT, params({ tenant: tenantB }))).rejects.toMatchObject(
      denied,
    );
    expect(await as('pos_app', tenantA, INSERT, params({ tenant: tenantA }))).toHaveLength(1);
  });

  it('cannot touch platform items from the app', async () => {
    const platform = await seed({ tenant: null });
    const touched = await as(
      'pos_app',
      tenantA,
      "UPDATE kernel.dead_letter_items SET status = 'DISCARDED' WHERE id = $1 RETURNING id",
      [platform],
    );
    expect(touched).toEqual([]);
    await expect(
      as('pos_app', tenantA, 'DELETE FROM kernel.dead_letter_items WHERE id = $1', [platform]),
    ).rejects.toMatchObject(denied);
  });
});

describe('kernel.dead_letter_items lifecycle columns', () => {
  it('lets the app and the kernel move an item along its lifecycle', async () => {
    const id = await seed({ tenant: tenantA });
    const replaying = await as<{ revision: string }>(
      'pos_app',
      tenantA,
      `UPDATE kernel.dead_letter_items
          SET status = 'REPLAYING', replay_count = replay_count + 1, revision = revision + 1,
              updated_at = now()
        WHERE id = $1 RETURNING revision::text`,
      [id],
    );
    expect(replaying).toEqual([{ revision: '2' }]);
    const resolved = await as<{ status: string }>(
      'pos_kernel',
      null,
      `UPDATE kernel.dead_letter_items
          SET status = 'RESOLVED', resolved_at = now(), resolved_by = 'job:replay:x:1',
              revision = revision + 1
        WHERE id = $1 RETURNING status`,
      [id],
    );
    expect(resolved).toEqual([{ status: 'RESOLVED' }]);
  });

  it('never changes what failed, for any role', async () => {
    const id = await seed({ tenant: tenantA });
    for (const column of ['task', 'original_payload', 'source_kind', 'tenant_id', 'created_at']) {
      await expect(
        as('pos_app', tenantA, `UPDATE kernel.dead_letter_items SET ${column} = ${column}`),
      ).rejects.toMatchObject(denied);
      await expect(
        as('pos_kernel', null, `UPDATE kernel.dead_letter_items SET ${column} = ${column}`),
      ).rejects.toMatchObject(denied);
    }
    await expect(
      tdb.postgres.sql("UPDATE kernel.dead_letter_items SET task = 'other.task' WHERE id = $1", [
        id,
      ]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'POS_IMMUTABLE_COLUMN' });
  });

  it('keeps purging to the kernel', async () => {
    const id = await seed({ tenant: tenantA });
    await expect(
      as('pos_app', tenantA, 'DELETE FROM kernel.dead_letter_items WHERE id = $1', [id]),
    ).rejects.toMatchObject(denied);
    expect(
      await as(
        'pos_kernel',
        null,
        'DELETE FROM kernel.dead_letter_items WHERE id = $1 RETURNING id',
        [id],
      ),
    ).toEqual([{ id }]);
  });

  it('requires who closed an item, and a reason to discard it', async () => {
    const id = await seed({ tenant: tenantA });
    await expect(
      as(
        'pos_kernel',
        null,
        "UPDATE kernel.dead_letter_items SET status = 'RESOLVED' WHERE id = $1",
        [id],
      ),
    ).rejects.toMatchObject(checkViolation);
    await expect(
      as(
        'pos_kernel',
        null,
        `UPDATE kernel.dead_letter_items
            SET status = 'DISCARDED', resolved_at = now(), resolved_by = 'ops:alice'
          WHERE id = $1`,
        [id],
      ),
    ).rejects.toMatchObject(checkViolation);
    await expect(
      as(
        'pos_kernel',
        null,
        "UPDATE kernel.dead_letter_items SET resolved_at = now(), resolved_by = 'ops:alice' WHERE id = $1",
        [id],
      ),
    ).rejects.toMatchObject(checkViolation);
  });

  it('requires each source kind to name what it failed on', async () => {
    const consumerKey = 'run-board';
    const outboxEventId = ids.next('obx');
    const inboundEventId = ids.next('ibe');
    const invalid: Item[] = [
      { tenant: null, sourceKind: 'EVENT_DELIVERY', consumerKey, outboxEventId },
      { tenant: tenantA, sourceKind: 'EVENT_DELIVERY', outboxEventId },
      { tenant: tenantA, sourceKind: 'EVENT_DELIVERY', consumerKey },
      { tenant: null, sourceKind: 'OUTBOX_FANOUT', outboxEventId },
      { tenant: tenantA, sourceKind: 'OUTBOX_FANOUT' },
      { tenant: tenantA, sourceKind: 'INBOUND_EVENT' },
      { tenant: tenantA, sourceKind: 'RETRY' },
    ];
    for (const item of invalid) {
      await expect(as('pos_kernel', null, INSERT, params(item))).rejects.toMatchObject(
        checkViolation,
      );
    }
    const valid: Item[] = [
      { tenant: tenantA, sourceKind: 'EVENT_DELIVERY', consumerKey, outboxEventId },
      { tenant: tenantA, sourceKind: 'OUTBOX_FANOUT', outboxEventId },
      { tenant: tenantA, sourceKind: 'INBOUND_EVENT', inboundEventId },
    ];
    for (const item of valid) await seed(item);
    expect(await as('pos_kernel', null, 'SELECT id FROM kernel.dead_letter_items')).toHaveLength(3);
  });

  it('keeps one live item per dead-lettered outbox row', async () => {
    const outboxEventId = ids.next('obx');
    await seed({ tenant: tenantA, sourceKind: 'OUTBOX_FANOUT', outboxEventId });
    await expect(
      as(
        'pos_kernel',
        null,
        INSERT,
        params({ tenant: tenantA, sourceKind: 'OUTBOX_FANOUT', outboxEventId }),
      ),
    ).rejects.toMatchObject(uniqueViolation);
    await tdb.postgres.sql(
      `UPDATE kernel.dead_letter_items
          SET status = 'RESOLVED', resolved_at = now(), resolved_by = 'job:outbox.publish'`,
    );
    await seed({ tenant: tenantA, sourceKind: 'OUTBOX_FANOUT', outboxEventId });
  });
});

describe('kernel.requeue_outbox_event', () => {
  const insertOutbox = async (tenant: TenantId, status: 'PENDING' | 'DEAD_LETTERED') => {
    const id = ids.next('obx');
    await tdb.postgres.sql(
      `INSERT INTO kernel.outbox_events
         (id, tenant_id, event_type, schema_version, aggregate_type, aggregate_id,
          aggregate_revision, partition_key, occurred_at, correlation_id, data_origin, envelope,
          envelope_bytes, status, attempts, last_error_code, available_at)
       VALUES ($1, $2, 'ProcedureCreated', '1', 'procedure', 'p-1', 1, $2, now(), $3, 'LIVE', '{}',
               2, $4, 10, 'DEPENDENCY_UNAVAILABLE', now() + interval '1 day')`,
      [id, tenant, ids.next('cor'), status],
    );
    return id;
  };
  const outbox = (id: string) =>
    tdb.postgres.sql<{ status: string; attempts: number; last_error_code: string; due: boolean }>(
      `SELECT status, attempts, last_error_code, available_at <= now() AS due
         FROM kernel.outbox_events WHERE id = $1`,
      [id],
    );
  const requeue = (tenant: TenantId | null, id: string) =>
    as<{ requeued: boolean }>(
      'pos_app',
      tenant,
      'SELECT kernel.requeue_outbox_event($1) AS requeued',
      [id],
    );

  it('puts the bound tenant’s dead-lettered row back in the queue, keeping its error', async () => {
    const id = await insertOutbox(tenantA, 'DEAD_LETTERED');
    expect(await requeue(tenantA, id)).toEqual([{ requeued: true }]);
    expect(await outbox(id)).toEqual([
      { status: 'PENDING', attempts: 0, last_error_code: 'DEPENDENCY_UNAVAILABLE', due: true },
    ]);
    expect(await requeue(tenantA, id)).toEqual([{ requeued: false }]);
  });

  it('never reaches another tenant’s row, a pending row or an unbound caller', async () => {
    const other = await insertOutbox(tenantB, 'DEAD_LETTERED');
    const pending = await insertOutbox(tenantA, 'PENDING');
    expect(await requeue(tenantA, other)).toEqual([{ requeued: false }]);
    expect(await requeue(tenantA, pending)).toEqual([{ requeued: false }]);
    await expect(requeue(null, other)).rejects.toMatchObject({
      code: '42501',
      message: 'POS_TENANT_UNBOUND',
    });
    expect(await outbox(other)).toMatchObject([{ status: 'DEAD_LETTERED', attempts: 10 }]);
  });
});

describe('kernel.tenant_job_health', () => {
  const enqueue = async (tenant: TenantId | null, runAt: string, maxAttempts = 3) => {
    const [row] = await tdb.postgres.sql<{ id: string }>(
      `SELECT id::text FROM graphile_worker.add_job('dlq.probe', $1::json, run_at => $2::timestamptz,
                                                    max_attempts => $3)`,
      [JSON.stringify({ data: {}, __pos: { tenantId: tenant } }), runAt, maxAttempts],
      'pos_kernel',
    );
    return row?.id ?? '';
  };
  const health = (tenant: TenantId | null) =>
    as<{ pending: string; running: string; failed_last_24h: string; oldest_due_at: Date | null }>(
      'pos_app',
      tenant,
      'SELECT * FROM kernel.tenant_job_health()',
    );

  beforeEach(async () => {
    await tdb.postgres.sql('DELETE FROM graphile_worker._private_jobs', [], 'pos_kernel');
  });

  it('counts only the bound tenant’s jobs', async () => {
    const due = '2026-12-01T00:00:00Z';
    await enqueue(tenantA, due);
    await enqueue(tenantA, '2099-01-01T00:00:00Z');
    const running = await enqueue(tenantA, due);
    const failed = await enqueue(tenantA, due, 1);
    await enqueue(tenantB, '2026-11-01T00:00:00Z');
    await enqueue(null, '2026-11-01T00:00:00Z');
    await tdb.postgres.sql(
      `UPDATE graphile_worker._private_jobs SET locked_at = now(), locked_by = 'w1' WHERE id = $1`,
      [running],
      'pos_kernel',
    );
    await tdb.postgres.sql(
      'UPDATE graphile_worker._private_jobs SET attempts = max_attempts WHERE id = $1',
      [failed],
      'pos_kernel',
    );

    const [row] = await health(tenantA);
    expect(row).toEqual({
      pending: '2',
      running: '1',
      failed_last_24h: '1',
      oldest_due_at: new Date(due),
    });
    expect(await health(ids.next('tnt'))).toEqual([
      { pending: '0', running: '0', failed_last_24h: '0', oldest_due_at: null },
    ]);
    await expect(health(null)).rejects.toMatchObject({
      code: '42501',
      message: 'POS_TENANT_UNBOUND',
    });
  });

  it('is owned by pos_kernel with a pinned search_path and executable by pos_app only', async () => {
    const rows = await tdb.postgres.sql<{
      proname: string;
      owner: string;
      secdef: boolean;
      config: string[];
      executors: string[];
    }>(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef,
              p.proconfig AS config,
              array(SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END
                      FROM aclexplode(p.proacl) a
                     WHERE a.privilege_type = 'EXECUTE'
                     ORDER BY 1) AS executors
         FROM pg_proc p
        WHERE p.pronamespace = 'kernel'::regnamespace
          AND p.proname IN ('requeue_outbox_event', 'tenant_job_health')
        ORDER BY p.proname`,
    );
    const expected = {
      owner: 'pos_kernel',
      secdef: true,
      config: ['search_path=pg_catalog, pg_temp'],
      executors: ['pos_app', 'pos_kernel'],
    };
    expect(rows).toEqual([
      { proname: 'requeue_outbox_event', ...expected },
      { proname: 'tenant_job_health', ...expected },
    ]);
    const [create] = await tdb.postgres.sql<{ allowed: boolean }>(
      "SELECT has_schema_privilege('pos_kernel', 'kernel', 'CREATE') AS allowed",
    );
    expect(create?.allowed).toBe(false);
  });
});
