import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import type { LoginRole } from '../../src/testing/postgres.js';

/** T02-025: partitioned, append-only `kernel.audit_events` (S02-AC-018, S02-DR-070/075/079). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenant = ids.next('tnt');

type Row = Record<string, unknown>;

const auditRow = (overrides: Row = {}): Row => ({
  id: ids.next('aud'),
  tenant_id: tenant,
  occurred_at: new Date(),
  kind: 'SYSTEM',
  action: 'kernel.test.recorded',
  result: 'SUCCEEDED',
  principal_type: 'SYSTEM_JOB',
  principal_ref: 'SYSTEM_JOB:test',
  surface: 'WORKER',
  correlation_id: ids.next('cor'),
  data_origin: 'LIVE',
  event_hash: `sha256:${'0'.repeat(64)}`,
  ...overrides,
});

/** One statement as `role` bound to `tenant`, committed. */
async function as(role: LoginRole, text: string, params: unknown[] = []): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: tdb.postgres.url(role) });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await client.query(text, params);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

function insert(role: LoginRole, row: Row) {
  const columns = Object.keys(row);
  return as(
    role,
    `INSERT INTO kernel.audit_events (${columns.join(', ')}) VALUES (${columns
      .map((_, i) => `$${String(i + 1)}`)
      .join(
        ', ',
      )}) RETURNING (SELECT c.relname FROM pg_class c WHERE c.oid = audit_events.tableoid)::text AS partition`,
    Object.values(row),
  );
}

const monthName = (offset: number) => {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  return `audit_events_y${String(d.getUTCFullYear())}m${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  await insert('pos_app', auditRow({ id: ids.next('aud') }));
});

afterAll(async () => {
  await tdb.stop();
});

describe('partitions', () => {
  it('has the DEFAULT partition and the current plus three future months', async () => {
    const parts = await tdb.postgres.sql<{ name: string }>(
      `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'kernel.audit_events'::regclass ORDER BY 1`,
    );
    expect(parts.map((p) => p.name)).toEqual(
      ['audit_events_default', ...[0, 1, 2, 3].map(monthName)].sort(),
    );
  });

  it('routes rows to their month and rows beyond the last partition to DEFAULT (E-15)', async () => {
    const current = await insert('pos_app', auditRow());
    expect(current.rows[0]).toEqual({ partition: monthName(0) });
    const far = await insert(
      'pos_app',
      auditRow({ occurred_at: new Date('2099-01-15T00:00:00Z') }),
    );
    expect(far.rows[0]).toEqual({ partition: 'audit_events_default' });
  });

  it('ensure_audit_partitions is idempotent, runs as pos_kernel only, and covers new partitions', async () => {
    const ensure = (role: LoginRole, months: number) =>
      as(role, 'SELECT kernel.ensure_audit_partitions($1) AS created', [months]);
    expect((await ensure('pos_kernel', 5)).rows).toEqual([{ created: 2 }]);
    expect((await ensure('pos_kernel', 5)).rows).toEqual([{ created: 0 }]);
    await expect(ensure('pos_app', 3)).rejects.toMatchObject({ code: '42501' });
    await expect(ensure('pos_kernel', 99)).rejects.toMatchObject({ code: '22023' });

    const newest = `kernel.${monthName(5)}`;
    const flags = await tdb.postgres.sql<{ rls: boolean; force: boolean; mutability: string }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force,
              obj_description(oid, 'pg_class') AS mutability
         FROM pg_class WHERE oid = $1::regclass`,
      [newest],
    );
    expect(flags[0]).toMatchObject({ rls: true, force: true });
    await expect(as('pos_kernel', `TRUNCATE ${newest}`)).rejects.toMatchObject({ code: '42501' });
    await expect(as('pos_migrator', `TRUNCATE ${newest}`)).rejects.toMatchObject({
      code: 'P0001',
      message: 'POS_IMMUTABLE_ROW',
    });
  });
});

describe('append-only for every role (S02-AC-018)', () => {
  const update = 'UPDATE kernel.audit_events SET action = action';
  const remove = 'DELETE FROM kernel.audit_events';

  it.each(['pos_app', 'pos_kernel'] as const)(
    '%s cannot update, delete or truncate',
    async (role) => {
      await expect(as(role, update)).rejects.toMatchObject({ code: '42501' });
      await expect(as(role, remove)).rejects.toMatchObject({ code: '42501' });
      await expect(as(role, 'TRUNCATE kernel.audit_events')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(as(role, `TRUNCATE kernel.${monthName(0)}`)).rejects.toMatchObject({
        code: '42501',
      });
    },
  );

  it('pos_migrator (the owner) sees no rows under FORCE RLS and cannot truncate', async () => {
    const immutable = { code: 'P0001', message: 'POS_IMMUTABLE_ROW' };
    expect((await as('pos_migrator', update)).rowCount).toBe(0);
    expect((await as('pos_migrator', remove)).rowCount).toBe(0);
    await expect(as('pos_migrator', 'TRUNCATE kernel.audit_events')).rejects.toMatchObject(
      immutable,
    );
    await expect(as('pos_migrator', 'TRUNCATE kernel.audit_events_default')).rejects.toMatchObject(
      immutable,
    );
  });

  it('the triggers stop row changes even for a role that bypasses RLS', async () => {
    const immutable = { code: 'P0001', message: 'POS_IMMUTABLE_ROW' };
    await expect(tdb.postgres.sql(update)).rejects.toMatchObject(immutable);
    await expect(tdb.postgres.sql(remove)).rejects.toMatchObject(immutable);
  });

  it('pos_kernel may insert SYSTEM rows and read every tenant', async () => {
    const other = ids.next('tnt');
    await insert('pos_kernel', auditRow({ tenant_id: other }));
    const seen = await as('pos_kernel', 'SELECT DISTINCT tenant_id FROM kernel.audit_events');
    expect(seen.rows.map((r: Row) => r['tenant_id'])).toEqual(
      expect.arrayContaining([tenant, other]),
    );
  });

  it('pos_analytics_ro has no access', async () => {
    await expect(as('pos_analytics_ro', 'SELECT 1 FROM kernel.audit_events')).rejects.toMatchObject(
      {
        code: '42501',
      },
    );
  });
});

describe('row constraints', () => {
  const violation = (constraint: string) => ({ code: '23514', constraint });

  it('rejects a controlled COMMAND row without authz fields (S02-DR-079)', async () => {
    const command = { kind: 'COMMAND', action: 'procedures.publish', controlled: true };
    await expect(insert('pos_app', auditRow(command))).rejects.toMatchObject(
      violation('audit_controlled_authz_ck'),
    );
    await expect(
      insert(
        'pos_app',
        auditRow({ ...command, authz_policy_version_id: 'pol-1', evaluated_principal: 'acc-1' }),
      ),
    ).resolves.toBeDefined();
  });

  it('ties error_code to result and requires a stage on rejections', async () => {
    await expect(insert('pos_app', auditRow({ result: 'REJECTED' }))).rejects.toMatchObject(
      violation('audit_result_error_ck'),
    );
    await expect(insert('pos_app', auditRow({ error_code: 'NOT_FOUND' }))).rejects.toMatchObject(
      violation('audit_result_error_ck'),
    );
    await expect(
      insert(
        'pos_app',
        auditRow({ kind: 'REJECTION', result: 'REJECTED', error_code: 'FORBIDDEN' }),
      ),
    ).rejects.toMatchObject(violation('audit_rejection_ck'));
  });

  it('checks ID formats, payload pairing and reason codes', async () => {
    await expect(insert('pos_app', auditRow({ id: 'aud_nope' }))).rejects.toMatchObject(
      violation('audit_id_ck'),
    );
    await expect(insert('pos_app', auditRow({ correlation_id: 'req-1' }))).rejects.toMatchObject(
      violation('audit_correlation_ck'),
    );
    await expect(insert('pos_app', auditRow({ payload: { a: 1 } }))).rejects.toMatchObject(
      violation('audit_payload_pair_ck'),
    );
    await expect(
      insert('pos_app', auditRow({ authz_reasons: ['free text with spaces'] })),
    ).rejects.toMatchObject(violation('audit_authz_reasons_ck'));
    await expect(
      insert('pos_app', auditRow({ authz_reasons: Array(17).fill('R') })),
    ).rejects.toMatchObject(violation('audit_authz_reasons_ck'));
  });

  it('keeps tenants apart under RLS (WITH CHECK)', async () => {
    await expect(insert('pos_app', auditRow({ tenant_id: ids.next('tnt') }))).rejects.toMatchObject(
      {
        code: '42501',
      },
    );
  });
});
