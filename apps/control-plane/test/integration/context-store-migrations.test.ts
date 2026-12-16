import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import {
  createTestDatabase,
  crossTenantHarness,
  loadDataCatalog,
  repoRoot,
} from '@procedureos/kernel/testing';
import type {
  CrossTenantParent,
  CrossTenantTable,
  TestDatabase,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T05-010: the context store tables (S05 design §3.5 – 3.11). Forced RLS keeps tenants apart
 * (S05-AC-037, INV-01); snapshots, sources and facts are insert-only and the other tables update
 * named columns only (S05-DR-174); the CHECKs repeat the stored invariants; the migration re-runs
 * as a no-op.
 */
const MIGRATION = join(repoRoot(), 'apps/control-plane/migrations/0023_context_store.sql');
const INSERT_ONLY = ['context_facts', 'context_snapshot_sources', 'context_snapshots'] as const;
const MUTABLE = [
  'context_edges',
  'context_objects',
  'context_refresh_jobs',
  'graph_query_registry',
] as const;
const TABLES = [...MUTABLE, ...INSERT_ONLY].sort();
const HASH = `sha256:${'a'.repeat(64)}`;
const T0 = new Date('2026-12-16T10:00:00.000Z');
const T1 = new Date('2026-12-16T10:02:00.000Z');

const ids = new UlidGenerator();
let tdb: TestDatabase;

type Row = Record<string, unknown>;

const tenantParent = (tenant: TenantId): CrossTenantParent => ({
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

/** Parents with IDs derived from the tenant's, so each tenant's rows can name them. */
const derived = (prefix: string, tenant: string) => `${prefix}_${tenant.slice(4)}`;

const contractRow = (tenant: string): Row => ({
  id: derived('cct', tenant),
  tenant_id: tenant,
  contract_key: 'probe',
  contract_version: '1.0.0',
  contract_ref: 'context-contract:probe@1.0.0',
  contract_hash: HASH,
  body: JSON.stringify({ key: 'probe', version: '1.0.0', noResultsMeansClear: false }),
  fact_schema_refs: ['schema:scoped-quality-context@1.0.0'],
  adapter_refs: ['adapter:jira-scoped-quality@1.0.0'],
  data_origin: 'LIVE',
  created_by: 'user:557058:author',
});

const snapshotRow = (tenant: string, overrides: Row = {}): Row => ({
  id: ids.next('css'),
  tenant_id: tenant,
  purpose: 'CHECKPOINT',
  checkpoint: 'RUN_START',
  run_id: ids.next('run'),
  contract_id: derived('cct', tenant),
  contract_hash: HASH,
  scope_kind: 'QUALIFICATION_SCOPE',
  scope_ref: JSON.stringify({ kind: 'QUALIFICATION_SCOPE' }),
  scope_hash: HASH,
  scope_resolution: JSON.stringify({ resolved: true }),
  access_context: 'INVOKING_USER',
  principal_kind: 'USER',
  principal_ref: '557058:evaluator',
  evaluation_time: T0,
  checked_at: T0,
  fresh_until: T1,
  state: 'known',
  policy: JSON.stringify({ onIncomplete: 'hold', onConflict: 'hold', onStale: 'hold' }),
  versions: JSON.stringify({ deriverEngine: 'declarative@1.0.0' }),
  discovery_summary: JSON.stringify({ attempted: false }),
  consistency: JSON.stringify({
    model: 'READ_AT_CHECKPOINT',
    atomicExternalLock: false,
    maxAgeSeconds: 120,
  }),
  live: true,
  snapshot_hash: HASH,
  correlation_id: 'corr-1',
  created_at: T0,
  ...overrides,
});

const sourceRow = (tenant: string, overrides: Row = {}): Row => ({
  tenant_id: tenant,
  snapshot_id: derived('css', tenant),
  source_key: 'qualityFindingRegister',
  role: 'REQUIRED',
  adapter_ref: 'adapter:jira-scoped-quality@1.0.0',
  adapter_kind: 'AUTHORITATIVE',
  coverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
  declared_scope: JSON.stringify({ projectIds: ['10001'] }),
  access_context: 'INVOKING_USER',
  principal_ref: '557058:evaluator',
  checked_at: T0,
  max_age_seconds: 120,
  fresh_until: T1,
  duration_ms: 40,
  outcome: 'OK',
  observed_object_keys: ['jira:issue:10042'],
  live: true,
  ...overrides,
});

const factRow = (tenant: string, overrides: Row = {}): Row => ({
  id: ids.next('cfa'),
  tenant_id: tenant,
  snapshot_id: derived('css', tenant),
  fact_name: 'qualityContext',
  schema_ref: 'schema:scoped-quality-context@1.0.0',
  field_name: 'applicableUnresolvedFinding',
  required: true,
  value: 'false',
  value_state: 'VALUE',
  provenance_class: 'AUTHORITATIVE_SOURCE',
  verification_status: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
  created_at: T0,
  ...overrides,
});

const objectRow = (tenant: string, overrides: Row = {}): Row => ({
  id: ids.next('cob'),
  tenant_id: tenant,
  canonical_key: `jira:issue:${String(Math.floor(Math.random() * 1e9))}`,
  source_system: 'JIRA',
  object_type: 'JIRA_ISSUE',
  source_object_id: '10042',
  last_access_context: 'INVOKING_USER',
  last_retrieved_at: T0,
  ...overrides,
});

const jobRow = (tenant: string, overrides: Row = {}): Row => {
  const runId = (overrides['run_id'] as string | undefined) ?? ids.next('run');
  return {
    id: ids.next('crj'),
    tenant_id: tenant,
    job_key: `ctx-refresh:${tenant}:${runId}:${derived('cct', tenant)}`,
    run_id: runId,
    contract_id: derived('cct', tenant),
    scope_ref: JSON.stringify({ kind: 'QUALIFICATION_SCOPE' }),
    scope_hash: HASH,
    trigger: 'SOURCE_VERSION_CHANGED',
    principal_mode: 'BACKGROUND_APP',
    source_keys: ['qualityFindingRegister'],
    requested_by: 'system:source-version-consumer',
    ...overrides,
  };
};

const graphQueryRow = (tenant: string, n: number, overrides: Row = {}): Row => ({
  tenant_id: tenant,
  query_key: `related-findings-${String(n)}`,
  query_version: '1.0.0',
  query_ref: `graph-query:related-findings-${String(n)}@1.0.0`,
  query_kind: 'CURATED',
  upstream_query_id: 'spk-02-recorded-id',
  description_key: 'pos.context.graph.relatedFindings',
  object_scopes: ['read:jira-work'],
  manifest_scopes: ['read:graph:jira'],
  variables_schema: JSON.stringify({ type: 'object' }),
  output_mapping: JSON.stringify({ items: 'nodes' }),
  max_results: 50,
  call_paths: ['BACKEND_AS_USER'],
  ...overrides,
});

const strip = ({ tenant_id: _, ...rest }: Row) => rest;
const contractParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.context_contracts',
  row: contractRow(tenant),
});
const snapshotParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.context_snapshots',
  row: snapshotRow(tenant, { id: derived('css', tenant) }),
});
/** An object ID unique per tenant and suffix; monotonic tenant IDs may differ only at the end. */
const objectIdOf = (tenant: string, suffix: string) =>
  `cob_${tenant.slice(4, 14)}${suffix}${tenant.slice(15)}`;
const objectParent = (tenant: TenantId, suffix: string): CrossTenantParent => ({
  table: 'public.context_objects',
  row: objectRow(tenant, {
    id: objectIdOf(tenant, suffix),
    canonical_key: `jira:issue:${suffix === 'A' ? '1' : '2'}`,
  }),
});

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.context_objects',
    parents: (tenant) => [tenantParent(tenant)],
    row: (n, tenant) => strip(objectRow(tenant, { canonical_key: `jira:issue:${String(n)}` })),
  },
  {
    table: 'public.context_edges',
    parents: (tenant) => [
      tenantParent(tenant),
      objectParent(tenant, 'A'),
      objectParent(tenant, 'B'),
    ],
    row: (n, tenant) => ({
      id: ids.next('ced'),
      from_object_id: objectIdOf(tenant, 'A'),
      to_object_id: objectIdOf(tenant, 'B'),
      relationship: 'RELATED_TO',
      native_type: `relates-${String(n)}`,
      native_source: 'JIRA_ISSUE_LINK',
      relmap_version: 'relmap@1.0.0',
      verification_status: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
      discovered_via: 'DIRECT_SOURCE_API',
      first_seen_at: T0,
      last_seen_at: T0,
    }),
  },
  {
    table: 'public.context_snapshots',
    parents: (tenant) => [tenantParent(tenant), contractParent(tenant)],
    row: (_n, tenant) => strip(snapshotRow(tenant)),
  },
  {
    table: 'public.context_snapshot_sources',
    parents: (tenant) => [tenantParent(tenant), contractParent(tenant), snapshotParent(tenant)],
    row: (n, tenant) => strip(sourceRow(tenant, { source_key: `register${String(n)}` })),
  },
  {
    table: 'public.context_facts',
    parents: (tenant) => [tenantParent(tenant), contractParent(tenant), snapshotParent(tenant)],
    row: (n, tenant) => strip(factRow(tenant, { field_name: `field${String(n)}` })),
  },
  {
    table: 'public.context_refresh_jobs',
    parents: (tenant) => [tenantParent(tenant), contractParent(tenant)],
    row: (_n, tenant) => strip(jobRow(tenant)),
  },
  {
    table: 'public.graph_query_registry',
    parents: (tenant) => [tenantParent(tenant)],
    row: (n, tenant) => strip(graphQueryRow(tenant, n)),
  },
];

/** Inserts as the superuser (bypasses RLS; constraints still apply). */
function insert(table: string, row: Row) {
  const columns = Object.keys(row);
  return tdb.postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Runs SQL as pos_app bound to the tenant. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

let tenant: TenantId;

/** One tenant with a contract and a snapshot to hang rows on. */
async function seed(): Promise<TenantId> {
  const id = ids.next('tnt');
  await insert('tenants', tenantParent(id).row);
  await insert('context_contracts', contractRow(id));
  await insert('context_snapshots', snapshotRow(id, { id: derived('css', id) }));
  return id;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenant = await seed();
});

describe('tenant isolation (S05-AC-037, INV-01)', () => {
  it('enables and forces row level security on every store table', async () => {
    const rows = await tdb.postgres.sql<{ relname: string; on: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual(TABLES);
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true });
  });

  it.each(HARNESS.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );
});

describe('pos_app privileges (S05-DR-174)', () => {
  it('never updates or deletes snapshots, sources or facts', async () => {
    await insert('context_snapshot_sources', sourceRow(tenant));
    await insert('context_facts', factRow(tenant));
    for (const statement of [
      `UPDATE public.context_snapshots SET state = 'unknown'`,
      `UPDATE public.context_snapshot_sources SET coverage = 'PARTIAL'`,
      `UPDATE public.context_facts SET value_state = 'SYSTEM'`,
      'DELETE FROM public.context_snapshots',
      'DELETE FROM public.context_snapshot_sources',
      'DELETE FROM public.context_facts',
    ]) {
      await expect(asTenant(tenant, statement)).rejects.toThrow();
    }
  });

  it('updates only the granted columns of the mutable tables', async () => {
    const object = objectRow(tenant);
    await insert('context_objects', object);
    await insert('context_refresh_jobs', jobRow(tenant));
    await insert('graph_query_registry', graphQueryRow(tenant, 1));
    await expect(
      asTenant(
        tenant,
        `UPDATE public.context_objects SET freshness_state = 'STALE_SOURCE_CHANGED',
           stale_since = now(), stale_reason = 'SOURCE_VERSION_CHANGED', updated_at = now()`,
      ),
    ).resolves.toBeDefined();
    await expect(
      asTenant(tenant, `UPDATE public.context_refresh_jobs SET status = 'RUNNING', attempts = 1`),
    ).resolves.toBeDefined();
    await expect(
      asTenant(tenant, 'UPDATE public.graph_query_registry SET consecutive_failures = 1'),
    ).resolves.toBeDefined();
    for (const statement of [
      `UPDATE public.context_objects SET canonical_key = 'jira:issue:9'`,
      `UPDATE public.context_objects SET source_object_id = '9'`,
      `UPDATE public.context_refresh_jobs SET run_id = ${lit(ids.next('run'))}`,
      `UPDATE public.graph_query_registry SET upstream_query_id = 'guessed'`,
      'DELETE FROM public.context_objects',
      'DELETE FROM public.context_refresh_jobs',
      'DELETE FROM public.graph_query_registry',
    ]) {
      await expect(asTenant(tenant, statement)).rejects.toThrow();
    }
  });
});

describe('context_snapshots CHECKs', () => {
  it.each([
    ['a checkpoint without the CHECKPOINT purpose', { purpose: 'ON_DEMAND' }, 'checkpoint_ck'],
    ['CHECKPOINT without a checkpoint', { checkpoint: null }, 'checkpoint_ck'],
    [
      'a sandbox snapshot outside SANDBOX_USER',
      { sandbox: true, data_origin: 'SANDBOX' },
      'sandbox_ck',
    ],
    [
      'the app principal at a checkpoint (D-11)',
      { access_context: 'APP_SERVICE_PRINCIPAL', principal_kind: 'APP' },
      'background_ck',
    ],
    [
      'a claimed atomic external lock (S05-DR-113)',
      {
        consistency: JSON.stringify({
          model: 'READ_AT_CHECKPOINT',
          atomicExternalLock: true,
          maxAgeSeconds: 120,
        }),
      },
      'consistency_ck',
    ],
    [
      'a known discovery batch',
      {
        purpose: 'DISCOVERY',
        checkpoint: null,
        contract_id: null,
        contract_hash: null,
        fresh_until: null,
      },
      'discovery_shape_ck',
    ],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await expect(insert('context_snapshots', snapshotRow(tenant, overrides))).rejects.toThrow(
      `context_snapshots_${constraint}`,
    );
  });

  it('accepts a discovery batch without contract or scope', async () => {
    await expect(
      insert(
        'context_snapshots',
        snapshotRow(tenant, {
          purpose: 'DISCOVERY',
          checkpoint: null,
          contract_id: null,
          contract_hash: null,
          scope_kind: null,
          scope_ref: null,
          scope_hash: null,
          scope_resolution: null,
          state: 'unknown',
          fresh_until: null,
        }),
      ),
    ).resolves.toEqual([]);
  });

  it('links previous and reused snapshots inserted in order in one transaction', async () => {
    const first = snapshotRow(tenant);
    const second = snapshotRow(tenant, {
      run_id: first['run_id'],
      previous_snapshot_id: first['id'],
      reused_from_snapshot_id: first['id'],
      changed_fields: ['qualityContext.state'],
    });
    const columns = Object.keys(first);
    const values = (row: Row) =>
      columns
        .map((c) => {
          const v = row[c];
          if (v === null || v === undefined) return 'NULL';
          if (v instanceof Date) return lit(v.toISOString());
          if (typeof v === 'boolean') return String(v);
          return lit(typeof v === 'string' ? v : JSON.stringify(v));
        })
        .join(', ');
    await asTenant(
      tenant,
      `INSERT INTO public.context_snapshots (${columns.join(', ')}) VALUES (${values(first)});
       INSERT INTO public.context_snapshots (${columns.join(', ')}, previous_snapshot_id,
         reused_from_snapshot_id, changed_fields)
       VALUES (${values(second)}, ${lit(String(first['id']))}, ${lit(String(first['id']))},
         ARRAY['qualityContext.state'])`,
    );
    const rows = await tdb.postgres.sql<{ previous_snapshot_id: string | null }>(
      'SELECT previous_snapshot_id FROM public.context_snapshots WHERE id = $1',
      [second['id']],
    );
    expect(rows).toEqual([{ previous_snapshot_id: first['id'] }]);
  });
});

describe('context_snapshot_sources and context_facts CHECKs', () => {
  it('never records a DISCOVERY source as complete (S05-DR-096)', async () => {
    await expect(
      insert(
        'context_snapshot_sources',
        sourceRow(tenant, {
          source_key: 'discovery:related-findings',
          role: 'DISCOVERY',
          adapter_kind: 'DISCOVERY',
          adapter_ref: 'adapter:teamwork-graph@1.0.0',
        }),
      ),
    ).rejects.toThrow('context_snapshot_sources_complete_ck');
  });

  it('names the reason of a truncated source and keeps it incomplete', async () => {
    await expect(
      insert(
        'context_snapshot_sources',
        sourceRow(tenant, { truncated: true, coverage: 'PARTIAL' }),
      ),
    ).rejects.toThrow('context_snapshot_sources_truncated_ck');
    await expect(
      insert(
        'context_snapshot_sources',
        sourceRow(tenant, { truncated: true, truncation_reason: 'MAX_RECORDS' }),
      ),
    ).rejects.toThrow('context_snapshot_sources_complete_ck');
  });

  it('keeps fresh_until = checked_at + max age (S05-DR-110)', async () => {
    await expect(
      insert('context_snapshot_sources', sourceRow(tenant, { max_age_seconds: 60 })),
    ).rejects.toThrow('context_snapshot_sources_fresh_ck');
  });

  it('finds the snapshots that observed an object through the GIN index (S05-DR-151)', async () => {
    await insert('context_snapshot_sources', sourceRow(tenant));
    const rows = await asTenant(
      tenant,
      `SELECT snapshot_id FROM public.context_snapshot_sources
        WHERE observed_object_keys @> ARRAY['jira:issue:10042']`,
    );
    expect(rows).toEqual([{ snapshot_id: derived('css', tenant) }]);
    const indexes = await tdb.postgres.sql<{ def: string }>(
      `SELECT pg_get_indexdef(indexrelid) AS def FROM pg_index
        WHERE indexrelid = 'public.ix_csss_observed'::regclass`,
    );
    expect(indexes[0]?.def).toContain('USING gin (observed_object_keys)');
  });

  it.each([
    ['a value with a null state', { value_state: 'NULL_UNKNOWN' }, 'null_ck'],
    ['no value with the VALUE state', { value: null }, 'null_ck'],
    ['a JSON null', { value: 'null' }, 'value_ck'],
    ['Graph attribution without Graph discovery', { graph_attributed: true }, 'graph_ck'],
  ])('refuses a fact with %s', async (_name, overrides, constraint) => {
    await expect(insert('context_facts', factRow(tenant, overrides))).rejects.toThrow(
      `context_facts_${constraint}`,
    );
  });

  it('keeps one row per snapshot, fact and field', async () => {
    await insert('context_facts', factRow(tenant));
    await expect(insert('context_facts', factRow(tenant))).rejects.toThrow(
      'context_facts_field_key',
    );
  });
});

describe('context_refresh_jobs and graph_query_registry', () => {
  it('keeps one active job per job key (ux_crj_active)', async () => {
    const runId = ids.next('run');
    await insert('context_refresh_jobs', jobRow(tenant, { run_id: runId }));
    await expect(insert('context_refresh_jobs', jobRow(tenant, { run_id: runId }))).rejects.toThrow(
      'ux_crj_active',
    );
    await expect(
      insert(
        'context_refresh_jobs',
        jobRow(tenant, { run_id: runId, status: 'CANCELLED', finished_at: T1 }),
      ),
    ).resolves.toEqual([]);
  });

  it('refuses a job key that names another run', async () => {
    await expect(
      insert('context_refresh_jobs', jobRow(tenant, { job_key: 'ctx-refresh:x:y:z' })),
    ).rejects.toThrow('context_refresh_jobs_key_ck');
  });

  it('runs only verified Graph queries within 200 results', async () => {
    await expect(
      insert('graph_query_registry', graphQueryRow(tenant, 1, { status: 'VERIFIED' })),
    ).rejects.toThrow('graph_query_registry_verified_ck');
    await expect(
      insert('graph_query_registry', graphQueryRow(tenant, 2, { max_results: 201 })),
    ).rejects.toThrow('graph_query_registry_max_results_ck');
    await expect(
      insert('graph_query_registry', graphQueryRow(tenant, 3, { call_paths: ['GATEWAY_APP'] })),
    ).rejects.toThrow('graph_query_registry_call_paths_ck');
  });
});

describe('catalog', () => {
  it('lists every store table under S05 with its mutability', async () => {
    const catalog = loadDataCatalog();
    for (const table of TABLES) {
      expect(catalog.tables.find((t) => t.table === table)).toMatchObject({
        owner: 'S05',
        mutability: (INSERT_ONLY as readonly string[]).includes(table) ? 'I' : 'M',
      });
    }
    const marks = await tdb.postgres.sql<{ relname: string; mutability: string }>(
      `SELECT relname, obj_description(oid, 'pg_class') AS mutability FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    for (const { relname, mutability } of marks) {
      expect({ relname, mutability }).toEqual({
        relname,
        mutability: `pos:mutability=${(INSERT_ONLY as readonly string[]).includes(relname) ? 'I' : 'M'}`,
      });
    }
  });
});

describe('migration', () => {
  it('re-runs without changing definitions or rows', async () => {
    await insert('context_snapshot_sources', sourceRow(tenant));
    const definitions = () =>
      tdb.postgres.sql(
        `SELECT c.relname, c.relacl::text AS acl, obj_description(c.oid, 'pg_class') AS mutability,
                (SELECT array_agg(pg_get_indexdef(i.indexrelid) ORDER BY 1)
                   FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
                (SELECT array_agg(k.conname || ' ' || pg_get_constraintdef(k.oid) ORDER BY 1)
                   FROM pg_constraint k WHERE k.conrelid = c.oid) AS constraints
           FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)
          ORDER BY c.relname`,
        [TABLES],
      );
    const rows = () =>
      Promise.all(
        TABLES.map((table) =>
          tdb.postgres.sql(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY 1`),
        ),
      );
    const before = await definitions();
    const rowsBefore = await rows();
    expect(before).toHaveLength(TABLES.length);
    await tdb.postgres.sql(
      `BEGIN;\n${readFileSync(MIGRATION, 'utf8')}\nCOMMIT;`,
      [],
      'pos_migrator',
    );
    expect(await definitions()).toEqual(before);
    expect(await rows()).toEqual(rowsBefore);
  });
});
