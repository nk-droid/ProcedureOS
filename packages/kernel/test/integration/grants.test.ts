import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { repoRoot, startTestPostgres } from '../../src/testing/postgres.js';
import type { LoginRole, TestPostgres } from '../../src/testing/postgres.js';

/** T02-008: kernel bootstrap migration, grant helpers and immutability (S02-DR-052/056/057). */
let db: TestPostgres;
const ids = new UlidGenerator();
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');

const bootstrapSql = () =>
  readFileSync(join(repoRoot(), 'apps/control-plane/migrations/0001_kernel_bootstrap.sql'), 'utf8');

const migrator = (text: string) => db.sql(text, [], 'pos_migrator');

/** One transaction as `role`, optionally bound to a tenant. */
async function as<T extends pg.QueryResultRow = pg.QueryResultRow>(
  role: LoginRole,
  tenant: string | null,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: db.url(role) });
  await client.connect();
  try {
    await client.query('BEGIN');
    if (tenant !== null) {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    }
    const result = await client.query<T>(text, params);
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

const denied = { code: '42501' };
const immutable = { code: 'P0001', message: 'POS_IMMUTABLE_ROW' };

const comment = async (table: string) =>
  (await db.sql<{ c: string | null }>('SELECT obj_description($1::regclass) AS c', [table]))[0]?.c;

beforeAll(async () => {
  db = await startTestPostgres();
  await migrator(`BEGIN;\n${bootstrapSql()}\nCOMMIT;`);
});

afterAll(async () => {
  await db.stop();
});

describe('0001_kernel_bootstrap', () => {
  it('applies again without error', async () => {
    await expect(migrator(`BEGIN;\n${bootstrapSql()}\nCOMMIT;`)).resolves.toBeDefined();
  });

  it('keeps the helpers away from runtime roles', async () => {
    await migrator('CREATE TABLE public.probe_exec (id int, tenant_id text NOT NULL)');
    for (const role of ['pos_app', 'pos_kernel'] as const) {
      await expect(
        as(role, null, "SELECT kernel.apply_mutable('public.probe_exec')"),
      ).rejects.toMatchObject(denied);
    }
  });

  it('lets runtime roles draw audit sequence numbers', async () => {
    const [row] = await as<{ n: string }>(
      'pos_app',
      null,
      "SELECT nextval('kernel.audit_events_seq') AS n",
    );
    expect(Number(row?.n)).toBeGreaterThan(0);
  });
});

describe('apply_insert_only (S02-AC-024)', () => {
  beforeAll(async () => {
    await migrator(
      `CREATE TABLE public.probe_i (id text PRIMARY KEY, tenant_id text NOT NULL, v text);
       SELECT kernel.apply_tenant_rls('public.probe_i');
       SELECT kernel.apply_insert_only('public.probe_i');`,
    );
    await as('pos_app', tenantA, "INSERT INTO probe_i VALUES ('i1', $1, 'v')", [tenantA]);
  });

  it('allows INSERT and SELECT for pos_app', async () => {
    expect(await as('pos_app', tenantA, 'SELECT id FROM probe_i')).toEqual([{ id: 'i1' }]);
  });

  it('denies UPDATE, DELETE and TRUNCATE to pos_app and pos_kernel', async () => {
    for (const role of ['pos_app', 'pos_kernel'] as const) {
      for (const statement of [
        "UPDATE probe_i SET v = 'x'",
        'DELETE FROM probe_i',
        'TRUNCATE probe_i',
      ]) {
        await expect(as(role, tenantA, statement)).rejects.toMatchObject(denied);
      }
    }
  });

  it('rejects mutations by trigger even when a grant drifts back', async () => {
    await migrator('GRANT UPDATE, DELETE ON public.probe_i TO pos_app');
    await expect(as('pos_app', tenantA, "UPDATE probe_i SET v = 'x'")).rejects.toMatchObject(
      immutable,
    );
    await expect(as('pos_app', tenantA, 'DELETE FROM probe_i')).rejects.toMatchObject(immutable);
    await expect(migrator('TRUNCATE public.probe_i')).rejects.toMatchObject(immutable);
    await migrator("SELECT kernel.apply_insert_only('public.probe_i')");
    await expect(as('pos_app', tenantA, 'DELETE FROM probe_i')).rejects.toMatchObject(denied);
  });

  it('is idempotent and records the mutability class', async () => {
    await migrator(
      `SELECT kernel.apply_tenant_rls('public.probe_i');
       SELECT kernel.apply_insert_only('public.probe_i');`,
    );
    const [counts] = await db.sql<{ policies: number; triggers: number }>(
      `SELECT (SELECT count(*)::int FROM pg_policy WHERE polrelid = 'public.probe_i'::regclass)
                AS policies,
              (SELECT count(*)::int FROM pg_trigger
                WHERE tgrelid = 'public.probe_i'::regclass AND NOT tgisinternal) AS triggers`,
    );
    expect(counts).toEqual({ policies: 1, triggers: 2 });
    expect(await comment('public.probe_i')).toBe('pos:mutability=I');
  });
});

describe('apply_tenant_rls (S02-DR-052)', () => {
  it('isolates tenants and fails closed without a tenant', async () => {
    await as('pos_app', tenantB, "INSERT INTO probe_i VALUES ('i2', $1, 'v')", [tenantB]);
    expect(await as('pos_app', tenantA, 'SELECT id FROM probe_i')).toEqual([{ id: 'i1' }]);
    expect(await as('pos_app', tenantB, 'SELECT id FROM probe_i')).toEqual([{ id: 'i2' }]);
    expect(await as('pos_app', null, 'SELECT id FROM probe_i')).toEqual([]);
    await expect(
      as('pos_app', tenantA, "INSERT INTO probe_i VALUES ('i3', $1, 'v')", [tenantB]),
    ).rejects.toMatchObject(denied);
  });

  it('refuses tables without tenant_id', async () => {
    await migrator('CREATE TABLE public.probe_global (id int)');
    await expect(
      migrator("SELECT kernel.apply_tenant_rls('public.probe_global')"),
    ).rejects.toMatchObject({ code: '42703', message: 'POS_NO_TENANT_COLUMN' });
  });

  it('propagates to the partitions of a partitioned parent', async () => {
    await migrator(
      `CREATE TABLE public.probe_p (id text, tenant_id text NOT NULL, at date NOT NULL)
         PARTITION BY RANGE (at);
       CREATE TABLE public.probe_p_2026 PARTITION OF public.probe_p
         FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
       SELECT kernel.apply_tenant_rls('public.probe_p');
       SELECT kernel.apply_append_only('public.probe_p');`,
    );
    await as('pos_app', tenantA, "INSERT INTO probe_p VALUES ('p1', $1, '2026-06-01')", [tenantA]);
    const [partition] = await db.sql<{ rls: boolean; force: boolean; policies: number }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force,
              (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS policies
         FROM pg_class c WHERE oid = 'public.probe_p_2026'::regclass`,
    );
    expect(partition).toEqual({ rls: true, force: true, policies: 1 });
    expect(await as('pos_app', tenantB, 'SELECT id FROM probe_p_2026')).toEqual([]);
    expect(await as('pos_app', tenantA, 'SELECT id FROM probe_p_2026')).toEqual([{ id: 'p1' }]);
    await expect(migrator('TRUNCATE public.probe_p_2026')).rejects.toMatchObject(immutable);
    await expect(as('pos_app', tenantA, 'DELETE FROM probe_p_2026')).rejects.toMatchObject(denied);
    expect(await comment('public.probe_p')).toBe('pos:mutability=A');
  });
});

describe('apply_kernel_table and apply_status_only_update', () => {
  beforeAll(async () => {
    await migrator(
      `CREATE TABLE public.probe_s (
         id text PRIMARY KEY, tenant_id text NOT NULL, payload text NOT NULL,
         status text NOT NULL, attempts int NOT NULL DEFAULT 0);
       SELECT kernel.apply_kernel_table('public.probe_s');
       SELECT kernel.apply_status_only_update('public.probe_s', ARRAY['status', 'attempts']);`,
    );
    for (const [id, tenant] of [
      ['s1', tenantA],
      ['s2', tenantB],
    ] as const) {
      await as('pos_app', tenant, "INSERT INTO probe_s VALUES ($1, $2, 'p', 'PENDING')", [
        id,
        tenant,
      ]);
    }
  });

  it('gives pos_kernel every tenant and pos_app only its own', async () => {
    expect(await as('pos_kernel', null, 'SELECT id FROM probe_s ORDER BY id')).toEqual([
      { id: 's1' },
      { id: 's2' },
    ]);
    expect(await as('pos_app', tenantA, 'SELECT id FROM probe_s')).toEqual([{ id: 's1' }]);
  });

  it('lets pos_kernel update only the status columns', async () => {
    await as('pos_kernel', null, "UPDATE probe_s SET status = 'PUBLISHED', attempts = 1");
    await expect(as('pos_kernel', null, "UPDATE probe_s SET payload = 'x'")).rejects.toMatchObject(
      denied,
    );
    await expect(as('pos_app', tenantA, "UPDATE probe_s SET status = 'x'")).rejects.toMatchObject(
      denied,
    );
  });

  it('rejects other column changes by trigger when a grant drifts', async () => {
    await migrator('GRANT UPDATE (payload) ON public.probe_s TO pos_kernel');
    await expect(as('pos_kernel', null, "UPDATE probe_s SET payload = 'x'")).rejects.toMatchObject({
      code: 'P0001',
      message: 'POS_IMMUTABLE_COLUMN',
    });
    await migrator(
      "SELECT kernel.apply_status_only_update('public.probe_s', ARRAY['status', 'attempts'])",
    );
    await expect(as('pos_kernel', null, "UPDATE probe_s SET payload = 'x'")).rejects.toMatchObject(
      denied,
    );
    expect(await comment('public.probe_s')).toBe('pos:mutability=M');
  });

  it('refuses unknown status columns', async () => {
    await expect(
      migrator("SELECT kernel.apply_status_only_update('public.probe_s', ARRAY['nope'])"),
    ).rejects.toMatchObject({ message: 'POS_UNKNOWN_STATUS_COLUMN' });
  });
});

describe('apply_mutable', () => {
  it('grants DML per the delete flag', async () => {
    await migrator(
      `CREATE TABLE public.probe_m (id text PRIMARY KEY, tenant_id text NOT NULL, v text);
       SELECT kernel.apply_tenant_rls('public.probe_m');
       SELECT kernel.apply_mutable('public.probe_m');`,
    );
    await as('pos_app', tenantA, "INSERT INTO probe_m VALUES ('m1', $1, 'v')", [tenantA]);
    await as('pos_app', tenantA, "UPDATE probe_m SET v = 'w'");
    await expect(as('pos_app', tenantA, 'DELETE FROM probe_m')).rejects.toMatchObject(denied);
    await migrator("SELECT kernel.apply_mutable('public.probe_m', true)");
    await as('pos_app', tenantA, 'DELETE FROM probe_m');
    expect(await as('pos_app', tenantA, 'SELECT id FROM probe_m')).toEqual([]);
    expect(await comment('public.probe_m')).toBe('pos:mutability=M');
  });
});

describe('notifications', () => {
  it('notify_outbox and notify_flags signal the kernel channels', async () => {
    await migrator(
      `CREATE TABLE public.probe_o (id text, tenant_id text NOT NULL);
       SELECT kernel.apply_tenant_rls('public.probe_o');
       SELECT kernel.apply_mutable('public.probe_o');
       CREATE TRIGGER pos_notify AFTER INSERT ON public.probe_o
         FOR EACH STATEMENT EXECUTE FUNCTION kernel.notify_outbox();
       CREATE TABLE public.probe_f (key text, tenant_id text);
       GRANT SELECT, INSERT ON public.probe_f TO pos_app;
       CREATE TRIGGER pos_notify AFTER INSERT OR UPDATE OR DELETE ON public.probe_f
         FOR EACH ROW EXECUTE FUNCTION kernel.notify_flags();`,
    );
    const listener = new pg.Client({ connectionString: db.url('pos_kernel') });
    await listener.connect();
    const received: { channel: string; payload: string | undefined }[] = [];
    listener.on('notification', (n) => received.push({ channel: n.channel, payload: n.payload }));
    await listener.query('LISTEN pos_outbox');
    await listener.query('LISTEN pos_flags');
    try {
      await as('pos_app', tenantA, "INSERT INTO probe_o VALUES ('o1', $1)", [tenantA]);
      await as('pos_app', null, "INSERT INTO probe_f VALUES ('pos.ui.newNav', NULL)");
      await expect.poll(() => received.length).toBe(2);
      expect(received).toEqual([
        { channel: 'pos_outbox', payload: '' },
        { channel: 'pos_flags', payload: 'pos.ui.newNav' },
      ]);
    } finally {
      await listener.end();
    }
  });
});
