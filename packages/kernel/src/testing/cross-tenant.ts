import type { TenantId } from '@procedureos/contracts';
import pg from 'pg';
import { UlidGenerator } from '../ids/ulid-generator.js';
import type { LoginRole, TestPostgres } from './postgres.js';

/**
 * Cross-tenant isolation probes for one tenant table (T02-011, S02-AC-021, INV-01). Every module
 * that owns a tenant table runs this in its integration tests; S21 reuses it for the invariant
 * suite.
 */
export type CrossTenantTable = {
  /** `table` or `schema.table`; must have a `tenant_id` column. */
  readonly table: string;
  /**
   * A valid row for the table without `tenant_id`; `n` keeps keys unique. `tenant` is the row's
   * tenant, for references to that tenant's parent rows.
   */
  readonly row: (n: number, tenant: TenantId) => Readonly<Record<string, unknown>>;
  /** Runtime roles to probe; default `pos_app`. */
  readonly roles?: readonly LoginRole[];
  /** Rows a tenant's rows reference, such as its `public.tenants` row; seeded first, once. */
  readonly parents?: (tenant: TenantId) => readonly CrossTenantParent[];
};

export type CrossTenantParent = {
  /** `table` or `schema.table`. */
  readonly table: string;
  readonly row: Readonly<Record<string, unknown>>;
};

export type CrossTenantCheck = {
  readonly role: LoginRole | 'admin';
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
};

export class CrossTenantIsolationError extends Error {
  readonly failures: readonly CrossTenantCheck[];

  constructor(table: string, failures: readonly CrossTenantCheck[]) {
    super(
      `${table} is not tenant-isolated:\n` +
        failures.map((f) => `  - ${f.role} ${f.name}: ${f.detail}`).join('\n'),
    );
    this.name = 'CrossTenantIsolationError';
    this.failures = failures;
  }
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** Row numbers stay unique across calls, so seeded keys never collide in one database. */
let rowNumber = 0;

function quote(name: string): string {
  if (!IDENTIFIER.test(name)) throw new TypeError(`invalid SQL identifier: ${name}`);
  return `"${name}"`;
}

type Outcome =
  { rowCount: number; rows: Record<string, unknown>[] } | { error: string; code: string };

/** One statement as `role` in a transaction that is always rolled back. */
async function probe(
  postgres: TestPostgres,
  role: LoginRole,
  tenant: TenantId | null,
  text: string,
  params: readonly unknown[] = [],
): Promise<Outcome> {
  const client = new pg.Client({ connectionString: postgres.url(role) });
  await client.connect();
  try {
    await client.query('BEGIN');
    if (tenant !== null)
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await client.query<Record<string, unknown>>(text, [...params]);
    return { rowCount: result.rowCount ?? 0, rows: result.rows };
  } catch (error) {
    const e = error as { message?: unknown; code?: unknown };
    return { error: String(e.message), code: typeof e.code === 'string' ? e.code : '' };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

const describe = (outcome: Outcome) =>
  'error' in outcome
    ? `failed ${outcome.code}: ${outcome.error}`
    : `affected ${String(outcome.rowCount)} row(s)`;

/** Runs every probe and reports each one; see {@link crossTenantHarness}. */
export async function checkCrossTenantIsolation(
  postgres: TestPostgres,
  spec: CrossTenantTable,
): Promise<CrossTenantCheck[]> {
  const parts = spec.table.split('.');
  const table = parts.map(quote).join('.');
  const qualified = parts.length === 1 ? `public.${spec.table}` : spec.table;
  const ids = new UlidGenerator();
  const tenantA = ids.next('tnt');
  const tenantB = ids.next('tnt');
  const insertable = (values: Readonly<Record<string, unknown>>) => {
    const columns = Object.keys(values).map(quote);
    return {
      columns: columns.join(', '),
      placeholders: columns.map((_, i) => `$${String(i + 1)}`).join(', '),
      params: Object.values(values),
    };
  };
  const rowFor = (tenant: TenantId) => {
    rowNumber += 1;
    return insertable({ ...spec.row(rowNumber, tenant), tenant_id: tenant });
  };
  const insertSql = (r: ReturnType<typeof rowFor>) =>
    `INSERT INTO ${table} (${r.columns}) VALUES (${r.placeholders})`;

  const checks: CrossTenantCheck[] = [];
  const flags = await postgres.sql<{ rls: boolean; force: boolean }>(
    'SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = $1::regclass',
    [qualified],
  );
  const forced = flags[0]?.rls === true && flags[0].force;
  checks.push({
    role: 'admin',
    name: 'rls_forced',
    ok: forced,
    detail: forced ? 'ENABLE and FORCE row level security' : 'RLS is not enabled and forced',
  });

  // Seed one row per tenant as the superuser (bypasses RLS; triggers still run).
  for (const tenant of [tenantA, tenantB]) {
    for (const parent of spec.parents?.(tenant) ?? []) {
      const p = insertable(parent.row);
      const target = parent.table.split('.').map(quote).join('.');
      await postgres.sql(`INSERT INTO ${target} (${p.columns}) VALUES (${p.placeholders})`, [
        ...p.params,
      ]);
    }
    const r = rowFor(tenant);
    await postgres.sql(insertSql(r), r.params);
  }

  for (const role of spec.roles ?? ['pos_app']) {
    const record = (name: string, ok: boolean, detail: string) => {
      checks.push({ role, name, ok, detail });
    };
    const denied = (outcome: Outcome) => 'error' in outcome;
    const noRows = (outcome: Outcome) => denied(outcome) || outcome.rowCount === 0;

    const visible = await probe(postgres, role, tenantA, `SELECT tenant_id FROM ${table}`);
    const leaked = 'rows' in visible ? visible.rows.filter((r) => r['tenant_id'] !== tenantA) : [];
    record(
      'read_other_tenant',
      leaked.length === 0,
      leaked.length === 0
        ? describe(visible)
        : `saw ${String(leaked.length)} row(s) of another tenant`,
    );

    const unset = await probe(postgres, role, null, `SELECT 1 FROM ${table}`);
    record('read_without_tenant', noRows(unset), describe(unset));

    const other = rowFor(tenantB);
    const insertOther = await probe(postgres, role, tenantA, insertSql(other), other.params);
    record('insert_other_tenant', denied(insertOther), describe(insertOther));

    const own = rowFor(tenantA);
    const insertUnset = await probe(postgres, role, null, insertSql(own), own.params);
    record('insert_without_tenant', denied(insertUnset), describe(insertUnset));

    const update = await probe(
      postgres,
      role,
      tenantA,
      `UPDATE ${table} SET "tenant_id" = "tenant_id" WHERE "tenant_id" = $1`,
      [tenantB],
    );
    record('update_other_tenant', noRows(update), describe(update));

    const move = await probe(
      postgres,
      role,
      tenantA,
      `UPDATE ${table} SET "tenant_id" = $1 WHERE "tenant_id" = $2`,
      [tenantB, tenantA],
    );
    record('move_row_to_other_tenant', noRows(move), describe(move));

    const remove = await probe(
      postgres,
      role,
      tenantA,
      `DELETE FROM ${table} WHERE "tenant_id" = $1`,
      [tenantB],
    );
    record('delete_other_tenant', noRows(remove), describe(remove));
  }
  return checks;
}

/**
 * Proves tenant isolation for one table: RLS is forced, and as each runtime role tenant A cannot
 * read, insert, update, move or delete tenant B's rows, and a session without a tenant sees and
 * writes nothing. Throws {@link CrossTenantIsolationError} listing every failed probe. Seeds one
 * row per tenant as the superuser and leaves them in place; probes are rolled back.
 */
export async function crossTenantHarness(
  postgres: TestPostgres,
  spec: CrossTenantTable,
): Promise<void> {
  const failures = (await checkCrossTenantIsolation(postgres, spec)).filter((c) => !c.ok);
  if (failures.length > 0) throw new CrossTenantIsolationError(spec.table, failures);
}
