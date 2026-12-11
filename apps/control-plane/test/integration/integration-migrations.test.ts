import { copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { migrateUp } from '@procedureos/kernel/migrate';
import { createTestDatabase, crossTenantHarness, repoRoot } from '@procedureos/kernel/testing';
import type {
  CrossTenantParent,
  CrossTenantTable,
  TestDatabase,
  TestPostgres,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T15-012: the integration tables (0009–0012). Forced RLS and composite references keep tenants
 * apart (S15-AC-030, INV-01); CHECKs bound enums and JSON shapes; the job key and the live-link
 * index are unique (S15-DR-052); pos_app updates only mutable columns and never deletes; the
 * migrations apply to a seeded database and re-run without changing anything.
 */
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
const INTEGRATION_MIGRATIONS = [
  '0009_integration_connections',
  '0010_integration_jobs',
  '0011_integration_issue_links',
  '0012_integration_adapter_health',
] as const;
const TABLES = [
  'adapter_health',
  'execution_issue_links',
  'integration_connections',
  'integration_jobs',
] as const;
const HASH = `sha256:${'0'.repeat(64)}`;
const ACTOR = 'app:LIFECYCLE';

const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;
let counter = 0;

async function provisionTenant(postgres: TestPostgres, cloudId: string): Promise<TenantId> {
  const [row] = await postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

/** A SQL literal for the test's own values; multi-statement scripts cannot take parameters. */
function lit(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new TypeError('unsupported literal');
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** Inserts as the superuser (bypasses RLS; constraints still apply). */
function insert(table: string, row: Readonly<Record<string, unknown>>, postgres = tdb.postgres) {
  const columns = Object.keys(row);
  return postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

const connection = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('ixn'),
  tenant_id: tenantId,
  provider: 'JIRA',
  adapter_key: 'adapter:jira-work-items',
  adapter_version: '1.0.0',
  config_hash: HASH,
  capabilities: JSON.stringify({ requireReadback: true }),
  created_by: ACTOR,
  updated_by: ACTOR,
  ...overrides,
});

const job = (tenantId: string, connectionId: string, overrides: Record<string, unknown> = {}) => {
  counter += 1;
  return {
    id: ids.next('ijb'),
    tenant_id: tenantId,
    connection_id: connectionId,
    adapter_key: 'adapter:jira-work-items',
    adapter_version: '1.0.0',
    operation: 'jira.issue.create',
    idempotency_key: `ik1:${counter.toString(16).padStart(64, '0')}`,
    request_hash: HASH,
    intent: JSON.stringify({ ruleKey: 'containment' }),
    principal_mode: 'APP',
    origin_module: 'runtime',
    origin_aggregate_type: 'execution_run',
    origin_aggregate_id: ids.next('run'),
    correlation_id: ids.next('cor'),
    ...overrides,
  };
};

const link = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('ilk'),
  tenant_id: tenantId,
  run_id: ids.next('run'),
  link_role: 'WORK_ITEM',
  jira_issue_id: '10001',
  created_by: 'job:integration.dispatch',
  ...overrides,
});

const health = (
  tenantId: string,
  connectionId: string,
  overrides: Record<string, unknown> = {},
) => ({
  tenant_id: tenantId,
  connection_id: connectionId,
  check_key: 'reachability',
  adapter_key: 'adapter:jira-work-items',
  checked_by: 'SCHEDULED',
  ...overrides,
});

/** The harness seeds each tenant's tenants row and, where referenced, one connection. */
const tenantRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.tenants',
  row: {
    id: tenant,
    cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
    environment: 'development',
    status: 'ACTIVE',
    provisioned_via: 'FIRST_INVOCATION',
    data_region: 'aws:us-west-2',
  },
});
const connectionIdOf = (tenant: TenantId) => `ixn_${tenant.slice(4)}`;
const connectionParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.integration_connections',
  row: connection(tenant, { id: connectionIdOf(tenant) }),
});
const strip = ({ tenant_id: _, ...rest }: Record<string, unknown>) => rest;

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.integration_connections',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) => strip(connection(tenant, { adapter_key: `adapter:probe-${String(n)}` })),
  },
  {
    table: 'public.integration_jobs',
    parents: (tenant) => [tenantRow(tenant), connectionParent(tenant)],
    row: (_n, tenant) => strip(job(tenant, connectionIdOf(tenant))),
  },
  {
    table: 'public.execution_issue_links',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) => strip(link(tenant, { jira_issue_id: String(20_000 + n) })),
  },
  {
    table: 'public.adapter_health',
    parents: (tenant) => [tenantRow(tenant), connectionParent(tenant)],
    row: (n, tenant) =>
      strip(health(tenant, connectionIdOf(tenant), { check_key: `project_access:${String(n)}` })),
  },
];

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = await provisionTenant(tdb.postgres, 'cloud-a');
  tenantB = await provisionTenant(tdb.postgres, 'cloud-b');
});

describe('tenant isolation (S15-AC-030, database layer)', () => {
  it('enables and forces row level security on every integration table', async () => {
    const rows = await tdb.postgres.sql<{ relname: string; on: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual([...TABLES]);
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true });
  });

  it.each(HARNESS.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );

  it("shows tenant B none of tenant A's jobs or links, even by ID", async () => {
    const conn = connection(tenantA);
    const j = job(tenantA, conn.id);
    const l = link(tenantA);
    await insert('integration_connections', conn);
    await insert('integration_jobs', j);
    await insert('execution_issue_links', l);

    expect(
      await asTenant(tenantB, `SELECT id FROM public.integration_jobs WHERE id = ${lit(j.id)}`),
    ).toEqual([]);
    expect(
      await asTenant(
        tenantB,
        `SELECT id FROM public.execution_issue_links WHERE id = ${lit(l.id)}`,
      ),
    ).toEqual([]);
    expect(
      await asTenant(
        tenantB,
        `UPDATE public.integration_jobs SET status = 'FAILED_PERMANENT' WHERE id = ${lit(j.id)}
         RETURNING id`,
      ),
    ).toEqual([]);
    expect(
      await asTenant(tenantA, `SELECT id FROM public.integration_jobs WHERE id = ${lit(j.id)}`),
    ).toEqual([{ id: j.id }]);
  });

  it("refuses references to another tenant's connection or job", async () => {
    const connOfB = connection(tenantB);
    await insert('integration_connections', connOfB);
    const jobOfB = job(tenantB, connOfB.id);
    await insert('integration_jobs', jobOfB);

    await expect(insert('integration_jobs', job(tenantA, connOfB.id))).rejects.toMatchObject({
      code: '23503',
      constraint: 'integration_jobs_connection_fk',
    });
    await expect(insert('adapter_health', health(tenantA, connOfB.id))).rejects.toMatchObject({
      code: '23503',
      constraint: 'adapter_health_connection_fk',
    });
    await expect(
      insert('execution_issue_links', link(tenantA, { created_by_job_id: jobOfB.id })),
    ).rejects.toMatchObject({ code: '23503', constraint: 'execution_issue_links_created_job_fk' });
  });
});

describe('integration_connections', () => {
  it('never persists an OFFLINE_FIXTURE connection', async () => {
    await expect(
      insert('integration_connections', connection(tenantA, { mode: 'OFFLINE_FIXTURE' })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'integration_connections_mode_ck' });
    await insert('integration_connections', connection(tenantA, { mode: 'REFERENCE' }));
  });

  it('keeps one connection per adapter key and tenant', async () => {
    await insert('integration_connections', connection(tenantA));
    await insert('integration_connections', connection(tenantB));
    await expect(insert('integration_connections', connection(tenantA))).rejects.toMatchObject({
      code: '23505',
      constraint: 'integration_connections_adapter_key',
    });
  });

  it('bounds providers and statuses and keeps secret references to SDK adapters', async () => {
    await expect(
      insert('integration_connections', connection(tenantA, { provider: 'GITHUB' })),
    ).rejects.toMatchObject({ constraint: 'integration_connections_provider_ck' });
    await expect(
      insert('integration_connections', connection(tenantA, { status: 'BROKEN' })),
    ).rejects.toMatchObject({ constraint: 'integration_connections_status_ck' });
    await expect(
      insert('integration_connections', connection(tenantA, { secret_ref: 'pos/sdk/key' })),
    ).rejects.toMatchObject({ constraint: 'integration_connections_secret_ref_ck' });
    await insert(
      'integration_connections',
      connection(tenantA, {
        provider: 'CUSTOM_SDK',
        adapter_key: 'adapter:acme-qms',
        secret_ref: 'pos/sdk/acme-qms',
      }),
    );
  });
});

describe('integration_jobs', () => {
  let connectionId: string;

  beforeEach(async () => {
    const conn = connection(tenantA);
    await insert('integration_connections', conn);
    connectionId = conn.id;
  });

  it('keeps the idempotency key unique per connection and operation (S15-DR-052)', async () => {
    const first = job(tenantA, connectionId);
    await insert('integration_jobs', first);
    await expect(
      insert(
        'integration_jobs',
        job(tenantA, connectionId, { idempotency_key: first.idempotency_key }),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'integration_jobs_idempotency_key' });
    await insert(
      'integration_jobs',
      job(tenantA, connectionId, {
        idempotency_key: first.idempotency_key,
        operation: 'jira.remotelink.upsert',
      }),
    );
  });

  it('bounds statuses and needs a lease while dispatched', async () => {
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, { status: 'PENDING' })),
    ).rejects.toMatchObject({ constraint: 'integration_jobs_status_ck' });
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, { status: 'DISPATCHED' })),
    ).rejects.toMatchObject({ constraint: 'integration_jobs_lease_ck' });
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, { status: 'UNKNOWN' })),
    ).rejects.toMatchObject({ constraint: 'integration_jobs_reconcile_ck' });
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, { attempt_count: 9 })),
    ).rejects.toMatchObject({ constraint: 'integration_jobs_attempts_ck' });
    await insert(
      'integration_jobs',
      job(tenantA, connectionId, {
        status: 'DISPATCHED',
        attempt_count: 1,
        dispatch_lease_until: new Date(),
      }),
    );
  });

  it('needs the authorizing user for a user-mode job', async () => {
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, { principal_mode: 'USER' })),
    ).rejects.toMatchObject({ constraint: 'integration_jobs_on_behalf_ck' });
    await insert(
      'integration_jobs',
      job(tenantA, connectionId, { principal_mode: 'USER', on_behalf_of: '557058:user-1' }),
    );
  });

  it.each([
    ['an idempotency key that is not ik1', { idempotency_key: 'retry-1' }, 'idempotency_key_ck'],
    ['an array intent', { intent: JSON.stringify([1]) }, 'intent_ck'],
    [
      'an intent over 32 KiB',
      { intent: JSON.stringify({ text: 'x'.repeat(33_000) }) },
      'intent_ck',
    ],
    [
      'a decision ref without its revisions',
      { decision_ref: JSON.stringify({ decisionId: 'dec_1' }) },
      'decision_ref_ck',
    ],
    [
      'error detail with upstream text',
      { last_error_detail: JSON.stringify({ detailKey: 'k', body: 'upstream says no' }) },
      'last_error_detail_ck',
    ],
  ])('rejects %s', async (_label, overrides, check) => {
    await expect(
      insert('integration_jobs', job(tenantA, connectionId, overrides)),
    ).rejects.toMatchObject({ code: '23514', constraint: `integration_jobs_${check}` });
  });
});

describe('execution_issue_links', () => {
  it('keeps one live link per run, issue and role (partial unique index)', async () => {
    const first = link(tenantA);
    await insert('execution_issue_links', first);
    const same = { run_id: first.run_id, jira_issue_id: first.jira_issue_id };
    await expect(insert('execution_issue_links', link(tenantA, same))).rejects.toMatchObject({
      code: '23505',
      constraint: 'execution_issue_links_active_key',
    });
    await insert('execution_issue_links', link(tenantA, { ...same, link_role: 'RELATED' }));
    await insert('execution_issue_links', link(tenantB, same));

    await asTenant(
      tenantA,
      `UPDATE public.execution_issue_links
          SET link_state = 'UNLINKED', unlinked_at = now(), unlinked_by = 'user:557058:admin'
        WHERE id = ${lit(first.id)}`,
    );
    await insert('execution_issue_links', link(tenantA, same));
  });

  it('records who unlinked and derives the remote link global id', async () => {
    await expect(
      insert('execution_issue_links', link(tenantA, { link_state: 'UNLINKED' })),
    ).rejects.toMatchObject({ constraint: 'execution_issue_links_unlinked_ck' });
    await expect(
      insert(
        'execution_issue_links',
        link(tenantA, { unlinked_at: new Date(), unlinked_by: 'user:557058:admin' }),
      ),
    ).rejects.toMatchObject({ constraint: 'execution_issue_links_unlinked_ck' });

    const runId = ids.next('run');
    await expect(
      insert(
        'execution_issue_links',
        link(tenantA, { run_id: runId, remote_link_global_id: `procedureos:${tenantB}:${runId}` }),
      ),
    ).rejects.toMatchObject({ constraint: 'execution_issue_links_global_id_ck' });
    await insert(
      'execution_issue_links',
      link(tenantA, { run_id: runId, remote_link_global_id: `procedureos:${tenantA}:${runId}` }),
    );
  });

  it('accepts numeric issue IDs only', async () => {
    await expect(
      insert('execution_issue_links', link(tenantA, { jira_issue_id: 'QA-12' })),
    ).rejects.toMatchObject({ constraint: 'execution_issue_links_issue_ck' });
  });
});

describe('adapter_health', () => {
  let connectionId: string;

  beforeEach(async () => {
    const conn = connection(tenantA);
    await insert('integration_connections', conn);
    connectionId = conn.id;
  });

  it('keeps one row per connection and check', async () => {
    await insert('adapter_health', health(tenantA, connectionId));
    await expect(insert('adapter_health', health(tenantA, connectionId))).rejects.toMatchObject({
      code: '23505',
      constraint: 'adapter_health_pkey',
    });
    await insert(
      'adapter_health',
      health(tenantA, connectionId, { check_key: 'scope_probe:read:jira-work' }),
    );
  });

  const gap = {
    kind: 'PROJECT_NOT_BROWSABLE_BY_APP',
    target: { projectId: '10000' },
    detectedAt: '2026-12-11T09:00:00.000Z',
    remediationKey: 'pos.admin.gap.projectNotBrowsable',
  };

  it.each([
    ['an unknown check key', { check_key: 'ping' }, 'check_key_ck'],
    ['a non-numeric project check', { check_key: 'project_access:QA' }, 'check_key_ck'],
    [
      'an unknown gap kind',
      { permission_gaps: JSON.stringify([{ ...gap, kind: 'NOPE' }]) },
      'gaps_ck',
    ],
    [
      'a gap with an extra field',
      { permission_gaps: JSON.stringify([{ ...gap, message: 'Forbidden' }]) },
      'gaps_ck',
    ],
    [
      'a gap without a remediation key',
      { permission_gaps: JSON.stringify([{ ...gap, remediationKey: 'fix it' }]) },
      'gaps_ck',
    ],
    [
      'a limitation without a message key',
      { known_limitations: JSON.stringify([{ since: '2026-12-01' }]) },
      'limitations_ck',
    ],
    ['detail with upstream text', { detail: JSON.stringify({ body: 'denied' }) }, 'detail_ck'],
    ['an error rate above 1', { error_rate_1h: 1.5 }, 'error_rate_ck'],
  ])('rejects %s', async (_label, overrides, check) => {
    await expect(
      insert('adapter_health', health(tenantA, connectionId, overrides)),
    ).rejects.toMatchObject({ code: '23514', constraint: `adapter_health_${check}` });
  });

  it('accepts well-formed gaps and limitations', async () => {
    await insert(
      'adapter_health',
      health(tenantA, connectionId, {
        status: 'DEGRADED',
        permission_gaps: JSON.stringify([gap]),
        known_limitations: JSON.stringify([
          { messageKey: 'pos.admin.limitation.graphPreview', since: '2026-12-01' },
        ]),
        detail: JSON.stringify({ lastErrorCode: 'FORBIDDEN' }),
        error_rate_1h: 0.25,
      }),
    );
    const [row] = await tdb.postgres.sql<{ gaps: number; rate: string }>(
      `SELECT jsonb_array_length(permission_gaps) AS gaps, error_rate_1h::text AS rate
         FROM public.adapter_health`,
    );
    expect(row).toEqual({ gaps: 1, rate: '0.2500' });
  });
});

describe('pos_app privileges', () => {
  it('updates only the mutable columns and never deletes', async () => {
    const conn = connection(tenantA);
    const j = job(tenantA, conn.id);
    const l = link(tenantA);
    await insert('integration_connections', conn);
    await insert('integration_jobs', j);
    await insert('execution_issue_links', l);
    await insert('adapter_health', health(tenantA, conn.id));

    const refused = [
      `UPDATE public.integration_connections SET adapter_key = 'adapter:other'`,
      `UPDATE public.integration_jobs SET intent = '{}'`,
      `UPDATE public.integration_jobs SET idempotency_key = ${lit(`ik1:${'f'.repeat(64)}`)}`,
      `UPDATE public.execution_issue_links SET run_id = ${lit(ids.next('run'))}`,
      `UPDATE public.adapter_health SET check_key = 'event_delivery'`,
      ...TABLES.map((table) => `DELETE FROM public.${table}`),
    ];
    const codes = await Promise.all(
      refused.map((statement) =>
        asTenant(tenantA, statement).then(
          () => 'allowed',
          (error: unknown) => (error as { code?: string }).code,
        ),
      ),
    );
    expect(codes).toEqual(refused.map(() => '42501'));

    const allowed = [
      `UPDATE public.integration_connections SET status = 'DISABLED', config = '{"a": 1}',
         revision = revision + 1 RETURNING id`,
      `UPDATE public.integration_jobs SET status = 'DISPATCHED', attempt_count = 1,
         dispatch_lease_until = now(), revision = revision + 1 RETURNING id`,
      `UPDATE public.execution_issue_links SET last_known_status_category = 'DONE',
         revision = revision + 1 RETURNING id`,
      `UPDATE public.adapter_health SET status = 'HEALTHY', revision = revision + 1
         RETURNING connection_id AS id`,
    ];
    const updated: number[] = [];
    for (const statement of allowed) updated.push((await asTenant(tenantA, statement)).length);
    expect(updated).toEqual([1, 1, 1, 1]);
  });
});

describe('migrations', () => {
  /** A directory with the repository's migrations up to and including `last`. */
  function migrationsThrough(last: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'pos-integration-migrations-'));
    for (const file of readdirSync(MIGRATIONS)) {
      if (file.endsWith('.sql') && file.slice(0, 4) <= last) {
        copyFileSync(join(MIGRATIONS, file), join(dir, file));
      }
    }
    return dir;
  }

  /** Grants, policies, indexes, constraints, triggers and comments of the integration tables. */
  const catalog = () =>
    tdb.postgres.sql(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              obj_description(c.oid, 'pg_class') AS mutability, c.relacl::text AS acl,
              (SELECT array_agg(a.attname || '=' || a.attacl::text ORDER BY a.attname)
                 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_acl,
              (SELECT array_agg(p.polname || ' ' || pg_get_expr(p.polqual, p.polrelid)
                                ORDER BY p.polname)
                 FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
              (SELECT array_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid))
                 FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
              (SELECT array_agg(k.conname || ' ' || pg_get_constraintdef(k.oid) ORDER BY k.conname)
                 FROM pg_constraint k WHERE k.conrelid = c.oid) AS constraints,
              (SELECT array_agg(t.tgname ORDER BY t.tgname)
                 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal) AS triggers
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)
        ORDER BY c.relname`,
      [TABLES],
    );

  const rows = async () =>
    Promise.all(
      TABLES.map((table) =>
        tdb.postgres.sql(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY 1`),
      ),
    );

  async function reapply() {
    for (const name of INTEGRATION_MIGRATIONS) {
      const sql = readFileSync(join(MIGRATIONS, `${name}.sql`), 'utf8');
      await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    }
  }

  it('apply to a database seeded through 0008 and leave its rows in place', async () => {
    const seeded = await createTestDatabase({ migrationsDir: migrationsThrough('0008') });
    try {
      const tenant = await provisionTenant(seeded.postgres, 'cloud-seeded');
      const before = await seeded.postgres.sql('SELECT id, revision FROM public.tenants');

      const applied = await migrateUp({
        connectionString: seeded.postgres.url('pos_migrator'),
        dir: migrationsThrough('0012'),
        appliedBy: 'vitest',
        buildVersion: '0.0.0-test',
      });
      expect(applied).toEqual([...INTEGRATION_MIGRATIONS]);
      expect(await seeded.postgres.sql('SELECT id, revision FROM public.tenants')).toEqual(before);

      const conn = connection(tenant);
      await insert('integration_connections', conn, seeded.postgres);
      await insert('integration_jobs', job(tenant, conn.id), seeded.postgres);
      await insert('execution_issue_links', link(tenant), seeded.postgres);
      await insert('adapter_health', health(tenant, conn.id), seeded.postgres);
    } finally {
      await seeded.stop();
    }
  });

  it('re-run without changes on an empty and on a seeded database', async () => {
    const empty = await catalog();
    expect(empty).toHaveLength(TABLES.length);
    await reapply();
    expect(await catalog()).toEqual(empty);

    const conn = connection(tenantA);
    await insert('integration_connections', conn);
    await insert('integration_jobs', job(tenantA, conn.id));
    await insert('execution_issue_links', link(tenantA));
    await insert(
      'adapter_health',
      health(tenantA, conn.id, {
        permission_gaps: JSON.stringify([
          {
            kind: 'SCOPE_NOT_EFFECTIVE',
            target: { scope: 'read:jira-work' },
            detectedAt: '2026-12-11T09:00:00.000Z',
            remediationKey: 'pos.admin.gap.scopeNotEffective',
          },
        ]),
      }),
    );
    const seeded = await rows();
    await reapply();
    expect(await catalog()).toEqual(empty);
    expect(await rows()).toEqual(seeded);
  });
});
