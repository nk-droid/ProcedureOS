import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T03-004: the tenancy tables (0005) and the resolver functions (0006). Tenants are isolated by
 * their own id, pos_app cannot create tenants or change identity columns, and concurrent
 * provisioning of one installation yields one tenant and one installation (S03-DR-005, -011).
 */
const TABLES = ['tenants', 'tenant_installations', 'tenant_settings', 'tenant_users'] as const;
const CLOUD_ID = 'cloud-a';
const JIRA_CONTEXT = 'ari:cloud:jira::site/cloud-a';
const CONFLUENCE_CONTEXT = 'ari:cloud:confluence::site/cloud-a';

let tdb: TestDatabase;
let counter = 0;

/** A fresh, valid ULID-shaped id with the given prefix. */
function nextId(prefix: 'tnt' | 'ins'): string {
  counter += 1;
  return `${prefix}_01JF${String(counter).padStart(22, '0')}`;
}

type Provisioned = {
  tenant_id: string;
  installation_id: string;
  tenant_status: string;
  tenant_created: boolean;
  installation_created: boolean;
};

type ProvisionInput = {
  readonly cloudId?: string;
  readonly installationId?: string;
  readonly context?: string;
  readonly product?: string;
};

async function provision(input: ProvisionInput = {}): Promise<Provisioned> {
  const rows = await tdb.postgres.sql<Provisioned>(
    `SELECT * FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2',
       'https://example.atlassian.net', $3, $4, $5, $6, 'ari:cloud:ecosystem::app/pos', 'env-1',
       '1.0.0', NULL, 'FIRST_INVOCATION')`,
    [
      nextId('tnt'),
      input.cloudId ?? CLOUD_ID,
      nextId('ins'),
      input.installationId ?? 'installation-1',
      input.context ?? JIRA_CONTEXT,
      input.product ?? 'JIRA',
    ],
    'pos_app',
  );
  const [row] = rows;
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row;
}

/** Runs SQL as pos_app with app.tenant_id set (or unset) for the session. */
function asTenant<T extends Record<string, unknown>>(tenantId: string | null, text: string) {
  const bind = tenantId === null ? '' : `SET app.tenant_id = '${tenantId}'; `;
  return tdb.postgres.sql<T>(`${bind}${text}`, [], 'pos_app');
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
});

describe('tenancy tables', () => {
  it('enables and forces row level security on every table', async () => {
    const rows = await tdb.postgres.sql<{ relname: string; on: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    expect(rows).toHaveLength(TABLES.length);
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true });
  });

  it('shows pos_app only the bound tenant', async () => {
    const a = await provision();
    const b = await provision({ cloudId: 'cloud-b', installationId: 'installation-b' });

    expect(await asTenant(a.tenant_id, 'SELECT id FROM public.tenants')).toEqual([
      { id: a.tenant_id },
    ]);
    expect(await asTenant(null, 'SELECT id FROM public.tenants')).toEqual([]);
    expect(
      await asTenant(a.tenant_id, 'SELECT tenant_id FROM public.tenant_installations'),
    ).toEqual([{ tenant_id: a.tenant_id }]);
    const updated = await asTenant(
      a.tenant_id,
      `UPDATE public.tenants SET status = 'ACTIVE' WHERE id = '${b.tenant_id}' RETURNING id`,
    );
    expect(updated).toEqual([]);
  });

  it('lets pos_app update lifecycle columns of its own tenant but not identity columns', async () => {
    const a = await provision();
    const updated = await asTenant(
      a.tenant_id,
      `UPDATE public.tenants SET status = 'ACTIVE' RETURNING status`,
    );
    expect(updated).toEqual([{ status: 'ACTIVE' }]);

    await expect(
      asTenant(a.tenant_id, `UPDATE public.tenants SET cloud_id = 'cloud-z'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asTenant(a.tenant_id, `UPDATE public.tenant_installations SET installation_id = 'other'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asTenant(
        a.tenant_id,
        `INSERT INTO public.tenants (id, cloud_id, environment, provisioned_via, data_region)
         VALUES ('${nextId('tnt')}', 'cloud-x', 'development', 'FIRST_INVOCATION', 'aws:us-west-2')`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(asTenant(a.tenant_id, `DELETE FROM public.tenant_users`)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('rejects settings outside the allowed shapes', async () => {
    const a = await provision();
    const insert = (column: string, value: string) =>
      tdb.postgres.sql(
        `INSERT INTO public.tenant_settings (tenant_id, demo_data_enabled, ${column})
         VALUES ($1, true, ${value})`,
        [a.tenant_id],
      );
    await expect(
      insert('demo_namespaces_allowed', `ARRAY['demo:ok', 'Demo:Bad']`),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(insert('environment_overrides', `'{"secretKey": true}'`)).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insert('org_name', `E'Acme\\nCorp'`)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('org_name', `' Acme'`)).rejects.toMatchObject({ code: '23514' });
    await insert('environment_overrides', `'{"bannerText": "Maintenance tonight"}'`);
  });
});

describe('tenancy.provision_tenant', () => {
  it('creates the tenant and installation once', async () => {
    const first = await provision();
    expect(first).toMatchObject({
      tenant_status: 'PROVISIONING',
      tenant_created: true,
      installation_created: true,
    });

    const again = await provision();
    expect(again).toEqual({ ...first, tenant_created: false, installation_created: false });

    const tenants = await tdb.postgres.sql(
      `SELECT provisioned_via, data_region, site_url FROM public.tenants`,
    );
    expect(tenants).toEqual([
      {
        provisioned_via: 'FIRST_INVOCATION',
        data_region: 'aws:us-west-2',
        site_url: 'https://example.atlassian.net',
      },
    ]);
  });

  it('links a second product on the same site to the same tenant', async () => {
    const jira = await provision();
    const confluence = await provision({
      installationId: 'installation-2',
      context: CONFLUENCE_CONTEXT,
      product: 'CONFLUENCE',
    });
    expect(confluence).toMatchObject({
      tenant_id: jira.tenant_id,
      tenant_created: false,
      installation_created: true,
    });
    expect(confluence.installation_id).not.toBe(jira.installation_id);
  });

  it('yields one tenant and one installation under concurrent first invocations', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => provision()));
    expect(new Set(results.map((r) => r.tenant_id)).size).toBe(1);
    expect(new Set(results.map((r) => r.installation_id)).size).toBe(1);
    expect(results.filter((r) => r.tenant_created)).toHaveLength(1);
    expect(results.filter((r) => r.installation_created)).toHaveLength(1);

    const [counts] = await tdb.postgres.sql<{ tenants: string; installations: string }>(
      `SELECT (SELECT count(*) FROM public.tenants) AS tenants,
              (SELECT count(*) FROM public.tenant_installations) AS installations`,
    );
    expect(counts).toEqual({ tenants: '1', installations: '1' });
  });

  it('never reuses a deleted tenant', async () => {
    const old = await provision();
    await tdb.postgres.sql(
      `UPDATE public.tenants SET status = 'DELETED', deleted_at = now() WHERE id = $1`,
      [old.tenant_id],
    );

    const fresh = await provision({ installationId: 'installation-new' });
    expect(fresh).toMatchObject({ tenant_created: true, installation_created: true });
    expect(fresh.tenant_id).not.toBe(old.tenant_id);

    await expect(provision()).rejects.toMatchObject({
      code: 'P0001',
      message: 'POS_INSTALLATION_OF_OTHER_TENANT',
    });
  });

  it('rejects values outside the table constraints', async () => {
    await expect(provision({ cloudId: 'not a cloud id' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(provision({ context: 'jira-site' })).rejects.toMatchObject({ code: '23514' });
    expect(await tdb.postgres.sql(`SELECT id FROM public.tenants`)).toEqual([]);
  });
});

describe('tenancy.resolve_installation', () => {
  it('returns the tenant behind an installation, or no row', async () => {
    const provisioned = await provision();
    const resolved = await tdb.postgres.sql(
      `SELECT * FROM tenancy.resolve_installation($1, $2)`,
      ['installation-1', JIRA_CONTEXT],
      'pos_app',
    );
    expect(resolved).toEqual([
      {
        tenant_id: provisioned.tenant_id,
        installation_id: provisioned.installation_id,
        tenant_status: 'PROVISIONING',
        installation_status: 'ACTIVE',
      },
    ]);

    const unknown = await tdb.postgres.sql(
      `SELECT * FROM tenancy.resolve_installation($1, $2)`,
      ['installation-1', CONFLUENCE_CONTEXT],
      'pos_app',
    );
    expect(unknown).toEqual([]);
  });
});

describe('resolver privileges', () => {
  it.each(['pos_kernel', 'pos_analytics_ro'] as const)('denies %s the functions', async (role) => {
    await expect(
      tdb.postgres.sql(`SELECT * FROM tenancy.resolve_installation('a', 'b')`, [], role),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('limits pos_tenant_resolver to the identity columns', async () => {
    await provision();
    const asResolver = (text: string) => tdb.postgres.sql(`SET ROLE pos_tenant_resolver; ${text}`);
    expect(await asResolver('SELECT id, cloud_id, status FROM public.tenants')).toHaveLength(1);
    await expect(asResolver('SELECT site_url FROM public.tenants')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asResolver(`UPDATE public.tenants SET status = 'ACTIVE'`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asResolver('SELECT * FROM public.tenant_settings')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('owns the functions as pos_tenant_resolver with a fixed search_path', async () => {
    const rows = await tdb.postgres.sql<{
      proname: string;
      owner: string;
      secdef: boolean;
      config: string[];
    }>(
      `SELECT proname, pg_get_userbyid(proowner) AS owner, prosecdef AS secdef, proconfig AS config
         FROM pg_proc WHERE pronamespace = 'tenancy'::regnamespace AND prosecdef ORDER BY proname`,
    );
    expect(rows).toEqual([
      {
        proname: 'current_data_origin',
        owner: 'pos_tenant_resolver',
        secdef: true,
        config: ['search_path=pg_catalog, pg_temp'],
      },
      {
        proname: 'provision_sample_tenant',
        owner: 'pos_tenant_resolver',
        secdef: true,
        config: ['search_path=pg_catalog, pg_temp'],
      },
      {
        proname: 'provision_tenant',
        owner: 'pos_tenant_resolver',
        secdef: true,
        config: ['search_path=pg_catalog, pg_temp'],
      },
      {
        proname: 'resolve_installation',
        owner: 'pos_tenant_resolver',
        secdef: true,
        config: ['search_path=pg_catalog, pg_temp'],
      },
    ]);
  });
});
