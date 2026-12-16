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
  TestPostgres,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T05-005 and T05-007: the context tables. Forced RLS keeps tenants apart (INV-01); the registry
 * tables are insert-only and subject mappings update only status and interval columns for
 * pos_app (S05-DR-174); CHECKs repeat the stored
 * invariants (S05-DR-031, -039, -049); the partial unique indexes separate published contracts
 * from sandbox drafts (design §3.3); the data catalog classifies every column; the migrations
 * re-run without changing anything.
 */
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
const CONTEXT_MIGRATIONS = ['0018_context_registry', '0019_context_mapping'] as const;
const REGISTRY_TABLES = ['context_contracts', 'fact_schemas'] as const;
const TABLES = ['context_contracts', 'fact_schemas', 'subject_mappings'] as const;
const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;

const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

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
function lit(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** Inserts as the superuser (bypasses RLS; constraints still apply). */
function insert(table: string, row: Readonly<Record<string, unknown>>) {
  const columns = Object.keys(row);
  return tdb.postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

const schemaRow = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('fsc'),
  tenant_id: tenantId,
  schema_ref: 'schema:scoped-quality-context@1.0.0',
  schema_key: 'scoped-quality-context',
  schema_version: '1.0.0',
  body: JSON.stringify({ ref: 'schema:scoped-quality-context@1.0.0' }),
  body_hash: HASH_A,
  origin: 'BUILTIN',
  created_by: 'app:CONTEXT_REGISTRY',
  ...overrides,
});

const contractRow = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('cct'),
  tenant_id: tenantId,
  contract_key: 'manufacturing.scoped-supplier-qualification',
  contract_version: '1.0.0',
  contract_ref: 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
  contract_hash: HASH_A,
  body: JSON.stringify({
    key: 'manufacturing.scoped-supplier-qualification',
    version: '1.0.0',
    noResultsMeansClear: false,
  }),
  fact_schema_refs: ['schema:scoped-quality-context@1.0.0'],
  adapter_refs: ['adapter:jira-scoped-quality@1.0.0'],
  data_origin: 'LIVE',
  created_by: 'user:557058:author',
  ...overrides,
});

const VALID_FROM = new Date('2026-12-10T00:00:00.000Z');

const mappingRow = (tenantId: string, overrides: Record<string, unknown> = {}) => {
  const id = ids.next('smp');
  return {
    id,
    tenant_id: tenantId,
    lineage_id: id,
    canonical_kind: 'SUPPLIER_SITE',
    canonical_id: 'SUP-ACME-SITE-01',
    external_system: 'JIRA',
    external_ref_type: 'JIRA_FIELD_VALUE',
    external_field_key: 'customfield_10042',
    external_value: 'SUP-ACME-SITE-01 ',
    external_value_norm: 'SUP-ACME-SITE-01',
    mapping_method: 'STABLE_ID_EXACT',
    proposed_by: 'user:557058:proposer',
    proposed_at: VALID_FROM,
    valid_from: VALID_FROM,
    ...overrides,
  };
};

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
const strip = ({ tenant_id: _, ...rest }: Record<string, unknown>) => rest;

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.fact_schemas',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) =>
      strip(
        schemaRow(tenant, {
          schema_ref: `schema:probe-${String(n)}@1.0.0`,
          schema_key: `probe-${String(n)}`,
          body: JSON.stringify({ ref: `schema:probe-${String(n)}@1.0.0` }),
        }),
      ),
  },
  {
    table: 'public.context_contracts',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) =>
      strip(
        contractRow(tenant, {
          data_origin: 'SANDBOX',
          contract_hash: `sha256:${String(n).padStart(64, '0')}`,
        }),
      ),
  },
  {
    table: 'public.subject_mappings',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) => strip(mappingRow(tenant, { canonical_id: `SUP-${String(n)}` })),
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

describe('tenant isolation (INV-01, database layer)', () => {
  it('enables and forces row level security on every context table', async () => {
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

  it("shows tenant B none of tenant A's contracts, even by ID", async () => {
    const row = contractRow(tenantA);
    await insert('context_contracts', row);
    expect(
      await asTenant(tenantB, `SELECT id FROM public.context_contracts WHERE id = ${lit(row.id)}`),
    ).toEqual([]);
    expect(
      await asTenant(tenantA, `SELECT id FROM public.context_contracts WHERE id = ${lit(row.id)}`),
    ).toEqual([{ id: row.id }]);
  });
});

describe('pos_app privileges', () => {
  it('inserts and reads registry rows but never updates or deletes them (class I)', async () => {
    await insert('fact_schemas', schemaRow(tenantA));
    await insert('context_contracts', contractRow(tenantA));
    const refused = [
      `UPDATE public.fact_schemas SET body_hash = ${lit(HASH_B)}`,
      `UPDATE public.context_contracts SET contract_hash = ${lit(HASH_B)}`,
      `UPDATE public.context_contracts SET registered_for = '{}'`,
      ...REGISTRY_TABLES.map((table) => `DELETE FROM public.${table}`),
      ...REGISTRY_TABLES.map((table) => `TRUNCATE public.${table}`),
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

    const mutability = await tdb.postgres.sql<{ relname: string; mutability: string }>(
      `SELECT relname, obj_description(oid, 'pg_class') AS mutability FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [REGISTRY_TABLES],
    );
    expect(mutability.map((m) => m.mutability)).toEqual(
      REGISTRY_TABLES.map(() => 'pos:mutability=I'),
    );
  });

  it('inserts through RLS for its own tenant only', async () => {
    const own = contractRow(tenantA);
    await asTenant(
      tenantA,
      `INSERT INTO public.context_contracts (id, tenant_id, contract_key, contract_version,
         contract_ref, contract_hash, body, fact_schema_refs, adapter_refs, data_origin, created_by)
       VALUES (${lit(own.id)}, ${lit(tenantA)}, ${lit(own.contract_key)}, '1.0.0',
         ${lit(own.contract_ref)}, ${lit(HASH_A)}, ${lit(own.body)},
         ARRAY['schema:scoped-quality-context@1.0.0'], ARRAY[]::text[], 'LIVE', 'user:557058:a')`,
    );
    await expect(
      asTenant(
        tenantA,
        `INSERT INTO public.fact_schemas (id, tenant_id, schema_ref, schema_key, schema_version,
           body, body_hash, origin, created_by)
         VALUES (${lit(ids.next('fsc'))}, ${lit(tenantB)}, 'schema:x@1.0.0', 'x', '1.0.0',
           '{"ref": "schema:x@1.0.0"}', ${lit(HASH_A)}, 'BUILTIN', 'app:CONTEXT_REGISTRY')`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('fact_schemas', () => {
  it('keeps one schema per tenant and ref', async () => {
    await insert('fact_schemas', schemaRow(tenantA));
    await insert('fact_schemas', schemaRow(tenantB));
    await expect(insert('fact_schemas', schemaRow(tenantA))).rejects.toMatchObject({
      code: '23505',
      constraint: 'fact_schemas_ref_key',
    });
  });

  it.each([
    [
      'a ref of another kind',
      { schema_ref: 'adapter:x@1.0.0', body: JSON.stringify({ ref: 'adapter:x@1.0.0' }) },
      'ref_ck',
    ],
    ['a key that does not match the ref', { schema_key: 'other' }, 'split_ck'],
    ['a body for another ref', { body: JSON.stringify({ ref: 'schema:x@1.0.0' }) }, 'body_ck'],
    ['an array body', { body: JSON.stringify([]) }, 'body_ck'],
    ['a hash that is not sha256', { body_hash: 'md5:00' }, 'hash_ck'],
    ['an unknown origin', { origin: 'AI' }, 'origin_ck'],
    ['a profile schema without its profile', { origin: 'INDUSTRY_PROFILE' }, 'provider_ck'],
    ['a provider on a built-in', { provided_by: 'profile:scoped-quality@1.0.0' }, 'provider_ck'],
    [
      'a provider that is not a profile ref',
      { provided_by: 'industry-manufacturing' },
      'provided_by_ck',
    ],
    ['an anonymous creator', { created_by: 'someone' }, 'created_by_ck'],
  ])('rejects %s', async (_label, overrides, check) => {
    await expect(insert('fact_schemas', schemaRow(tenantA, overrides))).rejects.toMatchObject({
      code: '23514',
      constraint: `fact_schemas_${check}`,
    });
  });

  it('accepts a profile schema with its profile', async () => {
    await expect(
      insert(
        'fact_schemas',
        schemaRow(tenantA, {
          origin: 'INDUSTRY_PROFILE',
          provided_by: 'profile:scoped-quality@1.0.0',
        }),
      ),
    ).resolves.toEqual([]);
  });
});

describe('context_contracts', () => {
  it('keeps one published contract per key and version (ux_cct_published)', async () => {
    await insert('context_contracts', contractRow(tenantA));
    await insert('context_contracts', contractRow(tenantB, { contract_hash: HASH_B }));
    for (const dataOrigin of ['LIVE', 'SYNTHETIC', 'RETROSPECTIVE']) {
      await expect(
        insert(
          'context_contracts',
          contractRow(tenantA, { contract_hash: HASH_B, data_origin: dataOrigin }),
        ),
      ).rejects.toMatchObject({ code: '23505', constraint: 'ux_cct_published' });
    }
  });

  it('lets sandbox drafts re-register a version with new content (ux_cct_sandbox)', async () => {
    await insert('context_contracts', contractRow(tenantA));
    await insert('context_contracts', contractRow(tenantA, { data_origin: 'SANDBOX' }));
    await insert(
      'context_contracts',
      contractRow(tenantA, { data_origin: 'SANDBOX', contract_hash: HASH_B }),
    );
    await expect(
      insert('context_contracts', contractRow(tenantA, { data_origin: 'SANDBOX' })),
    ).rejects.toMatchObject({ code: '23505', constraint: 'ux_cct_sandbox' });
  });

  it('indexes contracts by hash', async () => {
    const [index] = await tdb.postgres.sql<{ def: string }>(
      `SELECT pg_get_indexdef('public.ix_cct_hash'::regclass) AS def`,
    );
    expect(index?.def).toContain('(tenant_id, contract_hash)');
  });

  const body = (patch: Record<string, unknown>) =>
    JSON.stringify({
      key: 'manufacturing.scoped-supplier-qualification',
      version: '1.0.0',
      noResultsMeansClear: false,
      ...patch,
    });

  it.each([
    [
      'an empty result meaning clear (S05-DR-031)',
      { body: body({ noResultsMeansClear: true }) },
      'body_ck',
    ],
    [
      'a body without noResultsMeansClear',
      { body: JSON.stringify({ key: 'x', version: '1.0.0' }) },
      'body_ck',
    ],
    ['a body of another version', { body: body({ version: '2.0.0' }) }, 'body_ck'],
    [
      'a ref that does not match key and version',
      { contract_ref: 'context-contract:other@1.0.0' },
      'ref_ck',
    ],
    [
      'an uppercase key',
      {
        contract_key: 'Manufacturing',
        contract_ref: 'context-contract:Manufacturing@1.0.0',
        body: body({ key: 'Manufacturing' }),
      },
      'key_ck',
    ],
    [
      'a version with a leading zero',
      {
        contract_version: '01.0.0',
        contract_ref: 'context-contract:manufacturing.scoped-supplier-qualification@01.0.0',
        body: body({ version: '01.0.0' }),
      },
      'version_ck',
    ],
    ['no fact schemas', { fact_schema_refs: [] }, 'schema_refs_ck'],
    ['a malformed schema ref', { fact_schema_refs: ['scoped-quality-context'] }, 'schema_refs_ck'],
    ['a malformed adapter ref', { adapter_refs: ['jira'] }, 'adapter_refs_ck'],
    [
      'an unknown registration key',
      { registered_for: JSON.stringify({ runId: 'run_1' }) },
      'registered_for_ck',
    ],
    [
      'a non-string registration',
      { registered_for: JSON.stringify({ sandboxRunId: 1 }) },
      'registered_for_ck',
    ],
    ['an unknown data origin', { data_origin: 'DEMO' }, 'data_origin_ck'],
    ['a namespace outside demo', { namespace: 'prod' }, 'namespace_ck'],
  ])('rejects %s', async (_label, overrides, check) => {
    await expect(
      insert('context_contracts', contractRow(tenantA, overrides)),
    ).rejects.toMatchObject({ code: '23514', constraint: `context_contracts_${check}` });
  });

  it('accepts what S09 records about the registration', async () => {
    await expect(
      insert(
        'context_contracts',
        contractRow(tenantA, {
          registered_for: JSON.stringify({
            procedureVersionId: ids.next('pv'),
            artifactHash: HASH_B,
          }),
          namespace: 'demo:acme',
        }),
      ),
    ).resolves.toEqual([]);
  });
});

describe('subject_mappings', () => {
  it('lets pos_app change only status, conflict status and the interval end', async () => {
    const row = mappingRow(tenantA);
    await insert('subject_mappings', row);
    const refused = [
      `UPDATE public.subject_mappings SET canonical_id = 'SUP-OTHER'`,
      `UPDATE public.subject_mappings SET external_value = 'SUP-OTHER'`,
      `UPDATE public.subject_mappings SET mapping_method = 'REVIEWED_MAPPING'`,
      `UPDATE public.subject_mappings SET rationale = 'Changed after the fact.'`,
      `UPDATE public.subject_mappings SET valid_from = now()`,
      `UPDATE public.subject_mappings SET reviewed_by = 'user:557058:reviewer'`,
      `UPDATE public.subject_mappings SET version = 2`,
      `DELETE FROM public.subject_mappings`,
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
    expect(
      await asTenant(
        tenantA,
        `UPDATE public.subject_mappings SET status = 'SUPERSEDED', conflict_status = 'CONFLICT_DETECTED',
           valid_until = '2026-12-20T00:00:00Z', updated_at = now() WHERE id = ${lit(row.id)}
         RETURNING id`,
      ),
    ).toEqual([{ id: row.id }]);
  });

  it.each([
    ['an empty interval', { valid_until: VALID_FROM }, 'interval_ck'],
    [
      'an interval that ends before it starts',
      { valid_until: new Date('2026-12-01T00:00:00Z') },
      'interval_ck',
    ],
    [
      'a normalized value that is not the trimmed value',
      { external_value_norm: 'sup-acme-site-01' },
      'norm_ck',
    ],
    ['a blank value', { external_value: '   ', external_value_norm: '' }, 'norm_ck'],
    ['an unknown kind', { canonical_kind: 'VENDOR' }, 'kind_ck'],
    ['a canonical id with spaces', { canonical_id: 'SUP ACME' }, 'canonical_id_ck'],
    [
      'a field key that is not a Jira field',
      { external_field_key: 'Supplier Site' },
      'field_key_ck',
    ],
    ['an unknown method', { mapping_method: 'FUZZY' }, 'method_ck'],
    ['a short rationale', { rationale: 'ok' }, 'rationale_ck'],
    [
      'a reviewed mapping in force without a reviewer',
      { mapping_method: 'REVIEWED_MAPPING', rationale: 'Matches the supplier master.' },
      'review_ck',
    ],
    ['a reviewer without a time', { reviewed_by: 'user:557058:reviewer' }, 'reviewed_pair_ck'],
    ['a similarity outside candidates', { similarity: 0.9 }, 'similarity_candidate_ck'],
    ['a later version without a predecessor', { version: 2 }, 'lineage_start_ck'],
  ])('rejects %s', async (_label, overrides, check) => {
    await expect(insert('subject_mappings', mappingRow(tenantA, overrides))).rejects.toMatchObject({
      code: '23514',
      constraint: `subject_mappings_${check}`,
    });
  });

  it('keeps versions in their lineage and tenant', async () => {
    const first = mappingRow(tenantA);
    await insert('subject_mappings', first);
    const next = mappingRow(tenantA, {
      lineage_id: first.id,
      version: 2,
      supersedes_id: first.id,
      canonical_id: 'SUP-ACME-SITE-02',
    });
    await expect(insert('subject_mappings', next)).resolves.toEqual([]);
    await expect(
      insert(
        'subject_mappings',
        mappingRow(tenantA, { lineage_id: first.id, version: 2, supersedes_id: first.id }),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'subject_mappings_lineage_version_key' });
    await expect(
      insert(
        'subject_mappings',
        mappingRow(tenantB, { lineage_id: first.id, version: 3, supersedes_id: next.id }),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('keeps one establishing mapping in force per value and subject (ux_smp_active_exact)', async () => {
    await insert('subject_mappings', mappingRow(tenantA));
    await expect(insert('subject_mappings', mappingRow(tenantA))).rejects.toMatchObject({
      code: '23505',
      constraint: 'ux_smp_active_exact',
    });
    const candidate = {
      mapping_method: 'UNREVIEWED_CANDIDATE',
      suggested_by: 'FUZZY_MATCH',
      similarity: 0.82,
    };
    await insert('subject_mappings', mappingRow(tenantA, candidate));
    await insert('subject_mappings', mappingRow(tenantA, candidate));
    await insert('subject_mappings', mappingRow(tenantA, { status: 'SUPERSEDED' }));
    await insert('subject_mappings', mappingRow(tenantA, { canonical_kind: 'SUPPLIER' }));
    await insert('subject_mappings', mappingRow(tenantA, { canonical_id: 'SUP-ACME-SITE-02' }));
    await insert(
      'subject_mappings',
      mappingRow(tenantA, {
        mapping_method: 'REVIEWED_MAPPING',
        status: 'PENDING_REVIEW',
        rationale: 'The site code on the finding is the supplier master code.',
      }),
    );
  });
});

describe('data catalog', () => {
  it('classifies every column of the context tables', async () => {
    const catalog = loadDataCatalog();
    const columns = await tdb.postgres.sql<{ table: string; column: string }>(
      `SELECT table_name AS table, column_name AS column FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1) ORDER BY table_name, ordinal_position`,
      [TABLES],
    );
    const missing = columns.filter(({ table, column }) => {
      const entry = catalog.tables.find((t) => t.table === table && t.schema === 'public');
      return !(entry?.columns ?? []).some((c) => c.name === column);
    });
    expect(missing).toEqual([]);
    for (const table of TABLES) {
      expect(catalog.tables.find((t) => t.table === table)).toMatchObject({
        owner: 'S05',
        mutability: table === 'subject_mappings' ? 'M' : 'I',
      });
    }
  });
});

describe('migrations', () => {
  const definitions = () =>
    tdb.postgres.sql(
      `SELECT c.relname, c.relacl::text AS acl, obj_description(c.oid, 'pg_class') AS mutability,
              (SELECT array_agg(p.polname || ' ' || pg_get_expr(p.polqual, p.polrelid) ORDER BY p.polname)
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

  it('re-run without changing definitions or rows', async () => {
    await insert('fact_schemas', schemaRow(tenantA));
    await insert('context_contracts', contractRow(tenantA));
    await insert('subject_mappings', mappingRow(tenantA));
    const before = await definitions();
    expect(before).toHaveLength(TABLES.length);
    const rows = () =>
      Promise.all(
        TABLES.map((table) =>
          tdb.postgres.sql(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY 1`),
        ),
      );
    const rowsBefore = await rows();
    for (const name of CONTEXT_MIGRATIONS) {
      const sql = readFileSync(join(MIGRATIONS, `${name}.sql`), 'utf8');
      await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    }
    expect(await definitions()).toEqual(before);
    expect(await rows()).toEqual(rowsBefore);
  });
});
