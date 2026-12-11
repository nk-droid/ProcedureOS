import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import type { TenantId } from '@procedureos/contracts';
import type { CrossTenantParent, CrossTenantTable } from '../../src/testing/cross-tenant.js';
import {
  CrossTenantIsolationError,
  checkCrossTenantIsolation,
  crossTenantHarness,
} from '../../src/testing/cross-tenant.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-011: tenant isolation on every tenant table (S02-AC-021, NFR-SEC-001, INV-01). */
const REFERENCE_SQL = readFileSync(
  new URL('../sql/kernel_test_rls_ref.sql', import.meta.url),
  'utf8',
);

/**
 * One entry per tenant table in the migrated schema. A migration that adds a tenant table fails
 * the coverage test below until the table is listed here.
 */
const ids = new UlidGenerator();

/** The `public.tenants` row that S03 tables reference (S03-DR-012). */
const tenantRow = (tenant: TenantId): readonly CrossTenantParent[] => [
  {
    table: 'public.tenants',
    row: {
      id: tenant,
      cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
      environment: 'development',
      status: 'ACTIVE',
      provisioned_via: 'FIRST_INVOCATION',
      data_region: 'aws:us-west-2',
    },
  },
];

/** One custom role per tenant, with an ID derived from the tenant's. */
const roleIdOf = (tenant: TenantId) => `rol_${tenant.slice(4)}`;
const roleRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.roles',
  row: {
    id: roleIdOf(tenant),
    tenant_id: tenant,
    key: 'MEMBER_TARGET',
    name: 'Member target',
    kind: 'CUSTOM',
    permissions: JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]),
    created_by: 'user:557058:admin',
  },
});

/** One integration connection per tenant, with an ID derived from the tenant's. */
const connectionIdOf = (tenant: TenantId) => `ixn_${tenant.slice(4)}`;
const connectionRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.integration_connections',
  row: {
    id: connectionIdOf(tenant),
    tenant_id: tenant,
    provider: 'JIRA',
    adapter_key: 'adapter:jira-work-items',
    adapter_version: '1.0.0',
    config_hash: `sha256:${'0'.repeat(64)}`,
    capabilities: JSON.stringify({}),
    created_by: 'app:LIFECYCLE',
    updated_by: 'app:LIFECYCLE',
  },
});

const TENANT_TABLES: readonly CrossTenantTable[] = [
  {
    // Append-only; pos_kernel's kernel_all policy reads every tenant by design, so it is not probed.
    table: 'kernel.audit_events',
    row: () => ({
      id: ids.next('aud'),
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
    }),
    roles: ['pos_app', 'pos_analytics_ro'],
  },
  {
    // Seeded completed: a placeholder cannot commit (S02-DR-043). pos_kernel purges every tenant.
    table: 'kernel.idempotency_records',
    row: (n) => ({
      principal_key: 'USER:557058:test',
      command: 'createProcedure',
      idempotency_key: `key-${String(n).padStart(8, '0')}`,
      request_hash: `sha256:${'0'.repeat(64)}`,
      command_id: ids.next('cor').slice(4),
      response_status: 200,
      response_body: { ok: true },
      response_bytes: 11,
      correlation_id: ids.next('cor'),
      expires_at: new Date(Date.now() + 7 * 86_400_000),
    }),
    roles: ['pos_app'],
  },
  {
    // pos_app inserts and reads; only pos_kernel (kernel_all) updates status columns.
    table: 'kernel.outbox_events',
    row: () => ({
      id: ids.next('obx'),
      event_type: 'ProcedureCreated',
      schema_version: '1',
      aggregate_type: 'procedure',
      aggregate_id: 'prc_1',
      aggregate_revision: 1,
      partition_key: 'procedure:prc_1',
      occurred_at: new Date(),
      correlation_id: ids.next('cor'),
      data_origin: 'LIVE',
      envelope: { eventType: 'ProcedureCreated' },
      envelope_bytes: 32,
    }),
    roles: ['pos_app'],
  },
  {
    // Global rows (tenant_id NULL) are readable by every tenant but none is seeded here; the app
    // can neither write them nor see other tenants' overrides (T02-021).
    table: 'kernel.feature_flags',
    row: (n) => ({
      id: ids.next('ffl'),
      key: `pos.harness.flag${String(n)}`,
      value: JSON.stringify({ type: 'boolean', enabled: true }),
      reason: 'Seeded by the harness',
      updated_by: 'user:557058:admin',
    }),
    roles: ['pos_app'],
  },
  {
    // pos_app records and settles receipts; pos_kernel (kernel_all) reads and purges every tenant.
    table: 'kernel.inbound_events',
    row: (n) => ({
      id: ids.next('ibe'),
      source: 'INTERNAL_EVENT',
      consumer_key: 'run-board',
      dedupe_key: `obx_probe_${String(n)}`,
      event_kind: 'ExecutionStarted@1',
      payload_hash: `sha256:${'0'.repeat(64)}`,
      correlation_id: ids.next('cor'),
    }),
    roles: ['pos_app'],
  },
  {
    // Tenant items only: platform items (tenant_id NULL) are probed in dlq-table.test.ts.
    // pos_kernel (kernel_all) records fan-outs, replays platform items and purges every tenant.
    table: 'kernel.dead_letter_items',
    row: () => ({
      id: ids.next('dlq'),
      source_kind: 'JOB',
      task: 'integration.dispatch',
      job_key: 'ijb_probe',
      original_payload: JSON.stringify({ jobId: 'ijb_probe' }),
      attempts: 10,
      first_failed_at: new Date(),
      last_failed_at: new Date(),
      last_error_code: 'DEPENDENCY_UNAVAILABLE',
      last_error_class: 'TRANSIENT',
      error_fingerprint: `sha256:${'0'.repeat(64)}`,
      correlation_id: ids.next('cor'),
    }),
    roles: ['pos_app'],
  },
  // S03 tenancy (T03-004): each references its tenant row. tenants itself is isolated by id and
  // probed in the control plane's tenancy tests.
  {
    table: 'public.tenant_installations',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ins'),
      installation_id: `installation-${String(n)}`,
      installation_context: `ari:cloud:jira::site/cloud-${String(n)}`,
      product: 'JIRA',
      app_id: 'ari:cloud:ecosystem::app/test',
      environment_id: 'environment-1',
      environment_type: 'development',
      provisioned_via: 'FIRST_INVOCATION',
    }),
  },
  {
    // One row per tenant: the insert probes are refused before the primary key matters.
    table: 'public.tenant_settings',
    parents: tenantRow,
    row: () => ({ demo_data_enabled: true }),
  },
  {
    table: 'public.tenant_users',
    parents: tenantRow,
    row: (n) => ({ account_id: `557058:user-${String(n)}`, account_type: 'atlassian' }),
  },
  // S03 IAM (T03-005).
  {
    table: 'public.roles',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('rol'),
      key: `CUSTOM_${String(n)}`,
      name: `Custom ${String(n)}`,
      kind: 'CUSTOM',
      permissions: JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]),
      created_by: 'user:557058:admin',
    }),
  },
  {
    table: 'public.role_mappings',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('rmp'),
      key: `mapping-${String(n)}`,
      name: `Mapping ${String(n)}`,
      required_permissions: ['approval.decide'],
      created_by: 'user:557058:admin',
    }),
  },
  {
    // Each member references its own tenant's role (composite foreign key, S03-DR-012).
    table: 'public.role_members',
    parents: (tenant) => [...tenantRow(tenant), roleRow(tenant)],
    row: (n, tenant) => ({
      id: ids.next('rmb'),
      role_id: roleIdOf(tenant),
      principal_type: 'USER',
      principal_id: `557058:user-${String(n)}`,
      granted_by: 'user:557058:admin',
      granted_at: new Date(),
    }),
  },
  {
    table: 'public.sod_policies',
    parents: tenantRow,
    row: () => ({
      id: ids.next('sod'),
      rule_key: 'REQUESTER_SELF_APPROVAL',
      scope_kind: 'PROCEDURE',
      scope_id: ids.next('prc'),
    }),
  },
  {
    table: 'public.delegations',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('dlg'),
      delegator_account_id: `557058:user-${String(n)}`,
      delegate_account_id: `557058:delegate-${String(n)}`,
      permissions: ['approval.decide'],
      resource_scope: JSON.stringify({ kind: 'TENANT' }),
      valid_from: new Date(),
      valid_until: new Date(Date.now() + 86_400_000),
      reason: 'Leave cover',
      created_by: 'user:557058:admin',
    }),
  },
  {
    // Insert-only (class I): the update probes are refused by grants and the trigger.
    table: 'public.authorization_policy_versions',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('apv'),
      version_no: n,
      content_hash: `sha256:${'0'.repeat(64)}`,
      content: JSON.stringify({ schemaVersion: '1' }),
      cause: 'ROLE_CHANGED',
      caused_by_command: 'assignRole',
      correlation_id: ids.next('cor'),
      created_by: 'user:557058:admin',
    }),
  },
  // S15 integration (T15-012); jobs and health reference their tenant's connection (composite).
  {
    table: 'public.integration_connections',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ixn'),
      provider: 'JIRA',
      adapter_key: `adapter:probe-${String(n)}`,
      adapter_version: '1.0.0',
      config_hash: `sha256:${'0'.repeat(64)}`,
      capabilities: JSON.stringify({}),
      created_by: 'app:LIFECYCLE',
      updated_by: 'app:LIFECYCLE',
    }),
  },
  {
    table: 'public.integration_jobs',
    parents: (tenant) => [...tenantRow(tenant), connectionRow(tenant)],
    row: (n, tenant) => ({
      id: ids.next('ijb'),
      connection_id: connectionIdOf(tenant),
      adapter_key: 'adapter:jira-work-items',
      adapter_version: '1.0.0',
      operation: 'jira.issue.create',
      idempotency_key: `ik1:${n.toString(16).padStart(64, '0')}`,
      request_hash: `sha256:${'0'.repeat(64)}`,
      intent: JSON.stringify({ ruleKey: 'containment' }),
      principal_mode: 'APP',
      origin_module: 'runtime',
      origin_aggregate_type: 'execution_run',
      origin_aggregate_id: ids.next('run'),
      correlation_id: ids.next('cor'),
    }),
  },
  {
    table: 'public.execution_issue_links',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ilk'),
      run_id: ids.next('run'),
      link_role: 'WORK_ITEM',
      jira_issue_id: String(10_000 + n),
      created_by: 'job:integration.dispatch',
    }),
  },
  {
    table: 'public.adapter_health',
    parents: (tenant) => [...tenantRow(tenant), connectionRow(tenant)],
    row: (n, tenant) => ({
      connection_id: connectionIdOf(tenant),
      check_key: `project_access:${String(n)}`,
      adapter_key: 'adapter:jira-work-items',
      checked_by: 'SCHEDULED',
    }),
  },
  {
    table: 'public.kernel_test_rls_ref',
    row: (n) => ({ id: `ref_${String(n)}`, label: `row ${String(n)}` }),
    roles: ['pos_app', 'pos_analytics_ro'],
  },
];

let tdb: TestDatabase;

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [REFERENCE_SQL] });
});

afterAll(async () => {
  await tdb.stop();
});

describe('tenant tables', () => {
  it('every tenant table in the migrated schema has a harness entry', async () => {
    const tables = await tdb.postgres.sql<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'graphile_worker')
        ORDER BY 1`,
    );
    expect(tables.map((t) => t.name)).toEqual(TENANT_TABLES.map((t) => t.table).sort());
  });

  it.each(TENANT_TABLES.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );
});

describe('the harness', () => {
  it('reports every probe for a leaky table', async () => {
    const scratch = await createTestDatabase({ setupSql: [REFERENCE_SQL] });
    try {
      await scratch.postgres.sql(
        `CREATE TABLE public.leaky (id text PRIMARY KEY, tenant_id text NOT NULL, label text);
         GRANT SELECT, INSERT, UPDATE, DELETE ON public.leaky TO pos_app;`,
        [],
        'pos_migrator',
      );
      const spec = { table: 'public.leaky', row: (n: number) => ({ id: `l_${String(n)}` }) };
      const failed = (await checkCrossTenantIsolation(scratch.postgres, spec))
        .filter((check) => !check.ok)
        .map((check) => check.name);
      expect(failed).toEqual([
        'rls_forced',
        'read_other_tenant',
        'read_without_tenant',
        'insert_other_tenant',
        'insert_without_tenant',
        'update_other_tenant',
        'move_row_to_other_tenant',
        'delete_other_tenant',
      ]);
      await expect(crossTenantHarness(scratch.postgres, spec)).rejects.toBeInstanceOf(
        CrossTenantIsolationError,
      );
    } finally {
      await scratch.stop();
    }
  });

  it('flags RLS that is enabled but not forced', async () => {
    await tdb.postgres.sql(
      `CREATE TABLE public.unforced (id text PRIMARY KEY, tenant_id text NOT NULL);
       SELECT kernel.apply_tenant_rls('public.unforced');
       SELECT kernel.apply_mutable('public.unforced');
       ALTER TABLE public.unforced NO FORCE ROW LEVEL SECURITY;`,
      [],
      'pos_migrator',
    );
    try {
      const checks = await checkCrossTenantIsolation(tdb.postgres, {
        table: 'public.unforced',
        row: (n) => ({ id: `u_${String(n)}` }),
      });
      expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['rls_forced']);
    } finally {
      await tdb.reset();
    }
  });
});

describe('createTestDatabase', () => {
  it('applies the migrations and Graphile Worker, and reset restores the template', async () => {
    const applied = await tdb.postgres.sql<{ name: string }>(
      'SELECT name FROM kernel.schema_migrations ORDER BY version',
    );
    expect(applied.map((r) => r.name)).toContain('0001_kernel_bootstrap');
    const graphile = await tdb.postgres.sql<{ owner: string }>(
      "SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname = 'graphile_worker'",
    );
    expect(graphile).toEqual([{ owner: 'pos_kernel' }]);

    await tdb.postgres.sql(
      `INSERT INTO public.kernel_test_rls_ref (id, tenant_id, label)
       VALUES ('scratch', 'tnt_01JF0000000000000000000000', 'gone after reset')`,
    );
    await tdb.reset();
    expect(await tdb.postgres.sql('SELECT id FROM public.kernel_test_rls_ref')).toEqual([]);
    expect(
      await tdb.postgres.sql('SELECT 1 FROM pg_class WHERE relname = $1', ['unforced']),
    ).toEqual([]);
  });
});
