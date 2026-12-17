import {
  SCOPED_QUALITY_CONTEXT_SCHEMA_V1,
  contractHashOf,
  sha256Canonical,
} from '@procedureos/contracts';
import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { DomainRejection, UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  REFERENCE_ADAPTERS,
  REFERENCE_SOURCES,
  SRS_8_5_DECLARATION,
  referenceCatalog,
  scopedQualityContract,
} from '../../src/modules/context/__tests__/fixtures/scoped-quality.js';
import { ContextRegistry } from '../../src/modules/context/index.js';

/**
 * T05-005: contract registration and the registry export against PostgreSQL. Registration is
 * idempotent by `(key, version, hash)` (S05-AC-002, S05-DR-039); sandbox drafts may re-register a
 * version; built-ins materialize once (design §3.2); the export is byte-identical across runs
 * and across registry instances (S05-AC-001, S05-DR-047).
 */
const START = '2026-12-16T09:00:00.000Z' as Instant;
const AUTHOR = 'user:557058:author';

const ids = new UlidGenerator();
const registry = new ContextRegistry({
  clock: new FixedClock(START),
  ids,
  catalog: referenceCatalog(),
});

let tdb: TestDatabase;
let tenant: TenantId;
let other: TenantId;

const inTenant = <T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, fn);

async function provisionTenant(cloudId: string): Promise<TenantId> {
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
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

const register = (
  contract: unknown,
  dataOrigin: 'LIVE' | 'SANDBOX' = 'LIVE',
  tenantId: TenantId = tenant,
) =>
  inTenant(tenantId, (tx) =>
    registry.registerContract(tx, tenantId, { contract, dataOrigin, createdBy: AUTHOR }),
  );

/** The rejection's detail codes, as clients see them. */
async function rejection(promise: Promise<unknown>) {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DomainRejection);
  const { code, fieldErrors } = error as DomainRejection;
  return { code, fieldErrors: fieldErrors.map((f) => [f.path, f.code]) };
}

const count = async (table: string, tenantId: TenantId = tenant) => {
  const [row] = await tdb.postgres.sql<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.${table} WHERE tenant_id = $1`,
    [tenantId],
  );
  return row?.n;
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenant = await provisionTenant('cloud-a');
  other = await provisionTenant('cloud-b');
});

describe('registerContract (S05-AC-002)', () => {
  const contract = scopedQualityContract();

  it('returns the same cct_ for the same content', async () => {
    const first = await register(contract);
    expect(first).toMatchObject({
      created: true,
      ref: 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
      hash: contractHashOf(contract),
    });
    expect(first.id).toMatch(/^cct_/);
    await expect(register(structuredClone(contract))).resolves.toEqual({
      ...first,
      created: false,
    });
    expect(await count('context_contracts')).toBe(1);
  });

  it('refuses another hash for the same key@version with CONTRACT_VERSION_CONFLICT', async () => {
    await register(contract);
    const changed = { ...contract, freshness: { maxAgeSeconds: 300 } };
    expect(await rejection(register(changed))).toEqual({
      code: 'VALIDATION_FAILED',
      fieldErrors: [['payload.contract.version', 'CUSTOM:CONTRACT_VERSION_CONFLICT']],
    });
    await expect(register(scopedQualityContract('1.1.0'))).resolves.toMatchObject({
      created: true,
    });
  });

  it('lets a sandbox draft re-register the same version with new content', async () => {
    const published = await register(contract);
    const draft = { ...contract, freshness: { maxAgeSeconds: 300 } };
    const first = await register(draft, 'SANDBOX');
    expect(first).toMatchObject({ created: true, hash: contractHashOf(draft) });
    expect(first.id).not.toBe(published.id);
    await expect(register(draft, 'SANDBOX')).resolves.toEqual({ ...first, created: false });
    const second = await register({ ...draft, onStale: 'block' }, 'SANDBOX');
    expect(second.created).toBe(true);
    expect(await count('context_contracts')).toBe(3);
  });

  it('keeps tenants apart: the same key@version registers independently', async () => {
    const a = await register(contract);
    const b = await register({ ...contract, freshness: { maxAgeSeconds: 300 } }, 'LIVE', other);
    expect(b.created).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  it('stores the canonical body, its refs and the creator', async () => {
    const { id } = await register(contract);
    const [row] = await tdb.postgres.sql<Record<string, unknown>>(
      `SELECT body, fact_schema_refs, adapter_refs, data_origin, created_by, created_at,
              registered_for
         FROM public.context_contracts WHERE id = $1`,
      [id],
    );
    expect(row).toEqual({
      body: contract,
      fact_schema_refs: ['schema:scoped-quality-context@1.0.0'],
      adapter_refs: [
        'adapter:jira-scoped-quality@1.0.0',
        'adapter:teamwork-graph-supported-relations@1.0.0',
      ],
      data_origin: 'LIVE',
      created_by: AUTHOR,
      created_at: new Date(START),
      registered_for: {},
    });
  });

  it('refuses invalid contracts with their detail codes and stores nothing', async () => {
    expect(await rejection(register({ ...contract, noResultsMeansClear: true }))).toEqual({
      code: 'VALIDATION_FAILED',
      fieldErrors: [
        ['payload.contract.noResultsMeansClear', 'CUSTOM:NO_RESULTS_MEANS_CLEAR_FORBIDDEN'],
      ],
    });
    const facts = contract.facts.map((f) => ({
      ...f,
      schemaRef: 'schema:unknown-context@1.0.0',
    }));
    expect(await rejection(register({ ...contract, facts }))).toEqual({
      code: 'VALIDATION_FAILED',
      fieldErrors: [['payload.contract.facts[0].schemaRef', 'CUSTOM:SCHEMA_UNKNOWN']],
    });
    expect(await count('context_contracts')).toBe(0);
  });

  it('validates without writing', async () => {
    const result = await inTenant(tenant, (tx) => registry.validateContract(tx, tenant, contract));
    expect(result.ok).toBe(true);
    expect(await count('fact_schemas')).toBe(0);
  });
});

describe('ensureBuiltins', () => {
  it('materializes the built-in schemas once', async () => {
    await inTenant(tenant, (tx) => registry.ensureBuiltins(tx, tenant));
    await inTenant(tenant, (tx) => registry.ensureBuiltins(tx, tenant));
    await register(scopedQualityContract());
    const rows = await tdb.postgres.sql<Record<string, unknown>>(
      `SELECT schema_ref, body_hash, origin, provided_by, created_by FROM public.fact_schemas
        WHERE tenant_id = $1`,
      [tenant],
    );
    expect(rows).toEqual([
      {
        schema_ref: 'schema:scoped-quality-context@1.0.0',
        body_hash: sha256Canonical(SCOPED_QUALITY_CONTEXT_SCHEMA_V1),
        origin: 'BUILTIN',
        provided_by: null,
        created_by: 'app:CONTEXT_REGISTRY',
      },
    ]);
    expect(await count('fact_schemas', other)).toBe(0);
  });

  it('refuses a stored schema of the same ref with other content (SCHEMA_VERSION_CONFLICT)', async () => {
    const builtin = SCOPED_QUALITY_CONTEXT_SCHEMA_V1;
    const body = {
      ...builtin,
      knownRequires: { ...builtin.knownRequires, nonNullFields: ['scopeResolved'] },
    };
    await tdb.postgres.sql(
      `INSERT INTO public.fact_schemas (id, tenant_id, schema_ref, schema_key, schema_version, body,
         body_hash, origin, created_by)
       VALUES ($1, $2, $3, 'scoped-quality-context', '1.0.0', $4, $5, 'BUILTIN', 'app:CONTEXT_REGISTRY')`,
      [ids.next('fsc'), tenant, body.ref, JSON.stringify(body), sha256Canonical(body)],
    );
    expect(await rejection(inTenant(tenant, (tx) => registry.ensureBuiltins(tx, tenant)))).toEqual({
      code: 'VALIDATION_FAILED',
      fieldErrors: [['payload.schema.ref', 'CUSTOM:SCHEMA_VERSION_CONFLICT']],
    });
  });
});

describe('exportRegistrySnapshot (S05-AC-001, S05-DR-047)', () => {
  const exportOf = (instance: ContextRegistry, tenantId: TenantId = tenant) =>
    inTenant(tenantId, (tx) => instance.exportRegistrySnapshot(tx, tenantId));

  it('is byte-identical across 3 runs and across registry instances', async () => {
    const runs = [await exportOf(registry), await exportOf(registry), await exportOf(registry)];
    expect(new Set(runs.map((r) => r.canonical)).size).toBe(1);

    // A restarted process: new IDs, clock and catalog, adapters registered in another order.
    const restarted = new ContextRegistry({
      clock: new FixedClock('2026-12-17T10:00:00.000Z'),
      ids: new UlidGenerator(),
      catalog: referenceCatalog(
        [...REFERENCE_ADAPTERS].reverse(),
        [...REFERENCE_SOURCES].reverse(),
      ),
    });
    const after = await exportOf(restarted);
    expect(after.canonical).toBe(runs[0]?.canonical);
    expect(after.hash).toBe(runs[0]?.hash);
  });

  it('does not change when built-ins materialize or contracts register', async () => {
    const before = await exportOf(registry);
    await register(scopedQualityContract());
    await register(scopedQualityContract('2.0.0'), 'SANDBOX');
    expect((await exportOf(registry)).canonical).toBe(before.canonical);
    expect((await exportOf(registry, other)).canonical).toBe(before.canonical);
  });

  it('carries schemas, adapter capabilities and source declarations', async () => {
    const { snapshot, hash } = await exportOf(registry);
    expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(snapshot.factSchemas.map((s) => [s.ref, s.origin])).toEqual([
      ['schema:scoped-quality-context@1.0.0', 'BUILTIN'],
    ]);
    expect(snapshot.adapters.map((a) => [a.ref, a.kind])).toEqual([
      ['adapter:fixture-quality@1.0.0', 'AUTHORITATIVE'],
      ['adapter:jira-scoped-quality@1.0.0', 'AUTHORITATIVE'],
      ['adapter:teamwork-graph-supported-relations@1.0.0', 'DISCOVERY'],
    ]);
    expect(snapshot.sources.map((s) => s.key)).toEqual([
      'correctiveActionRegister',
      'qualityFindingRegister',
    ]);
  });
});

describe('ensureDeclaredContract (IF-14)', () => {
  /** A published version's PDL document as Postgres returns it: jsonb reorders object keys. */
  const document = (version = '1.0.0') => ({
    key: 'manufacturing.scoped-supplier-qualification',
    revalidationCheckpoints: [
      'run_start',
      'controlled_approval',
      'qualification_decision',
      'external_application_if_configured',
    ],
    qualificationScope: {
      kind: 'component_revision',
      bindings: {
        revision: 'inputs.componentRevision',
        supplier: 'inputs.supplierId',
        component: 'inputs.componentId',
        supplierSite: 'inputs.supplierSiteId',
        receivingPlant: 'inputs.receivingPlantId',
      },
    },
    contextContract: { ...SRS_8_5_DECLARATION.contextContract, version },
    contextFacts: SRS_8_5_DECLARATION.contextFacts,
  });
  const REF = 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0';
  const ensure = (
    doc: Record<string, unknown>,
    ref = REF,
    dataOrigin: 'LIVE' | 'SANDBOX' = 'LIVE',
  ) =>
    inTenant(tenant, (tx) =>
      registry.ensureDeclaredContract(tx, tenant, {
        ref,
        document: doc,
        dataOrigin,
        createdBy: 'app:CONTEXT_REGISTRY',
      }),
    );
  const stored = () =>
    tdb.postgres.sql<{ contract_hash: string }>(
      'SELECT contract_hash FROM public.context_contracts WHERE tenant_id = $1',
      [tenant],
    );

  it('registers the contract a version declares once, as the reference normalizes it', async () => {
    expect(await ensure(document())).toBe('REGISTERED');
    expect(await ensure(document())).toBe('PRESENT');
    expect((await stored()).map((r) => r.contract_hash)).toEqual([
      contractHashOf(scopedQualityContract()),
    ]);
  });

  it('registers nothing for a ref the document does not declare, or for a sandbox run', async () => {
    expect(await ensure(document('1.1.0'))).toBe('NOT_DECLARED');
    expect(await ensure(document(), REF, 'SANDBOX')).toBe('NOT_DECLARED');
    const none: Record<string, unknown> = document();
    delete none['contextContract'];
    expect(await ensure(none)).toBe('NOT_DECLARED');
    expect(await stored()).toEqual([]);
  });
});
