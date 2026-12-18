import { readFile, readdir } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGatewayCore, createJiraClient } from '@procedureos/atlassian-gateway';
import type {
  AtlassianTransport,
  GatewayCall,
  JiraClient,
  TransportResponse,
} from '@procedureos/atlassian-gateway';
import {
  DEFAULT_PUBLICATION_POLICY,
  IAM_EVENTS,
  TENANCY_EVENTS,
  buildEventRegistry,
} from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  ContinuationRef,
  CorrelationId,
  ExecutionFacts,
  Instant,
  PrefixedId,
  Principal,
  ResourceRef,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  CursorCodec,
  FlagRegistry,
  KernelAuditReader,
  KernelAuditWriter,
  KernelOutboxWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
  defineCommand,
} from '@procedureos/kernel';
import type { CursorKey } from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeFlagReader,
  FitSigner,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { registerAdministrationCommands } from '../../src/composition/administration.js';
import { commandTelemetry, composeCommands } from '../../src/composition/commands.js';
import { composeAuthorization } from '../../src/composition/iam.js';
import { composeQueries } from '../../src/composition/queries.js';
import { composeTenantResolver, tenancyTelemetry } from '../../src/composition/tenancy.js';
import { ContextBuilder } from '../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../src/kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../src/kernel/fit/verify-fit.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../src/kernel/http/server.js';
import { accountPseudonymizer, createLogger } from '../../src/kernel/logging.js';
import {
  ContinuationSource,
  GatewayDirectorySource,
  GatewayPrincipalSearch,
  IdentityDirectory,
} from '../../src/modules/iam/index.js';
import type { AuthzFactsLoader } from '../../src/modules/iam/index.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import {
  TEMPLATE_ROLE_SEEDS,
  DEFAULT_SOD_POLICIES,
} from '../../src/modules/iam/domain/seed-defaults.js';
import {
  insertDirectoryEntry,
  readDirectoryEntry,
  readDirectoryRecords,
  readMemberDisplayNames,
  writeGroupMemberships,
} from '../../src/modules/iam/infra/directory-repository.js';
import {
  existingRoleKeys,
  existingTenantSodRules,
  insertTemplateRoles,
  insertTenantSodPolicies,
  loadPolicyRows,
  lockTenantPolicy,
  notifyPolicyChanged,
  readPolicyPointer,
  versionHash,
  writePolicyVersion,
} from '../../src/modules/iam/infra/policy-repository.js';
import {
  countEffectiveAssignments,
  effectiveAdminAssignments,
  findActiveAssignment,
  insertAssignment,
  listAssignments,
  listTenantUsers,
  readAssignment,
  readRoleByKey,
  readRoles,
  revokeAssignment,
  searchTenantUsers,
} from '../../src/modules/iam/infra/role-assignment-repository.js';
import {
  countEffectiveMappingMembers,
  findActiveMappingMember,
  insertMappingMember,
  insertRoleMapping,
  listMappingMembers,
  readMappingMember,
  readRoleMappingByKey,
  readRoleMappings,
  writeRoleMapping,
} from '../../src/modules/iam/infra/role-mapping-repository.js';
import { GatewaySiteAdminCheck, TenancyTenantResolver } from '../../src/modules/tenancy/index.js';
import {
  activateTenant,
  ensureTenantSettings,
  provisionInstallation,
  readInstallationDetails,
  readTenantSiteUrl,
  readTenantSettings,
  resolveInstallation,
  touchLastSeen,
  provisionSampleTenant,
  readTenantKind,
  retireSampleTenant,
  writeTenantSettings,
} from '../../src/modules/tenancy/infra/tenancy-repository.js';
import { registryRecorder } from '../../src/kernel/metrics.js';

/**
 * T03-029, INV-01: tenant isolation of everything S03 owns (S03-AC-004, S03-AC-005; S03-DR-011,
 * S03-DR-012; ADM-001, ADM-002, NFR-SEC-001). Two tenants hold mirrored data under identical keys:
 * the template role keys, the `finance-approvers` mapping, the same group IDs and one person with
 * an account on both sites. Bound to tenant A, every S03 repository method, raw SQL as `pos_app`
 * and the authorization services read and write no row of tenant B, through RLS and through the
 * statements' own tenant predicate independently. Each tenant also has a few rows under keys only
 * it uses, so a leak shows even where an answer is a set of keys.
 *
 * Deferred: `explainAuthorizationDecision` (T03-011) does not exist yet.
 */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const NOW = '2026-12-11T09:00:00.000Z' as Instant;
const VALID_FROM = '2026-01-01T00:00:00.000Z';
/** One person, two sites: the same Atlassian account in both tenants (the FIT principal in AC-004). */
const SHARED = FIT_TEST.accountId;
const ADMIN = '557058:admin';
const BY_ADMIN = `user:${ADMIN}`;
const OTHER = '557058:other';
const FINANCE = 'finance-approvers';
const G_FINANCE = 'grp-finance';
const G_ADMINS = 'grp-admins';
const GRANT_JSON = JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]);
/** The approval both tenants hold under the same ID. */
const APPROVAL: ResourceRef = { kind: 'APPROVAL', id: ids.next('apr') };

type Site = 'A' | 'B';

const SITES = {
  A: {
    cloudId: 'cloud-a',
    siteUrl: 'https://site-a.example.test',
    installationId: 'ari:cloud:ecosystem::installation/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    // The shared account approves for finance on site A and administers site B.
    sharedGroups: [G_FINANCE],
    minIndependentApprovals: 1,
  },
  B: {
    cloudId: 'cloud-b',
    siteUrl: 'https://site-b.example.test',
    installationId: 'ari:cloud:ecosystem::installation/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    sharedGroups: [G_ADMINS],
    minIndependentApprovals: 2,
  },
} as const;

/** One tenant of the pair and the IDs its mirrored rows got. */
type Tenant = {
  readonly site: Site;
  readonly tenantId: TenantId;
  readonly cloudId: string;
  /** The Forge installation, and the row the resolver created for it. */
  readonly installationId: string;
  readonly installationRowId: PrefixedId<'ins'>;
  readonly installationContext: string;
  /** `finance-approvers`. */
  readonly mappingId: string;
  readonly policyVersionId: PrefixedId<'apv'>;
  /** An account only this tenant's directory knows. */
  readonly onlyHere: string;
};

let tdb: TestDatabase;
let clock: FixedClock;
let a: Tenant;
let b: Tenant;

const user = (accountId: string): Principal => ({ type: 'USER', accountId });

const ctxOf = (
  t: Tenant,
  principal: Principal = user(SHARED),
  correlationId: CorrelationId = ids.next('cor'),
): TrustedContext =>
  trustedContext({
    tenantId: t.tenantId,
    cloudId: t.cloudId,
    installationId: t.installationId,
    principal,
    correlationId,
  });

const inTenant = <T>(t: Tenant, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(ctxOf(t), {}, fn);

/** Superuser SQL: bypasses RLS, constraints and triggers still apply. */
const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

/** A SQL literal for the suite's own values; multi-statement scripts cannot take parameters. */
function lit(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  if (Array.isArray(value)) return `ARRAY[${value.map(lit).join(', ')}]::text[]`;
  throw new TypeError('unsupported literal');
}

/** Raw SQL as `pos_app`, bound to `t` for the session, or to no tenant. */
function asApp<T extends Record<string, unknown>>(t: Tenant | null, statement: string) {
  const bind = t === null ? '' : `SET app.tenant_id = ${lit(t.tenantId)}; `;
  return tdb.postgres.sql<T>(`${bind}${statement}`, [], 'pos_app');
}

/** The rows a write statement returned, or the SQLSTATE that refused it. */
async function attempt(statement: Promise<readonly unknown[]>): Promise<number | string> {
  try {
    return (await statement).length;
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const memberships = (groupIds: readonly string[], syncedAt: string = NOW) =>
  JSON.stringify({ groupIds, syncedAt, truncated: false, source: 'GATEWAY' });

// ---------------------------------------------------------------------------------------------
// Builders

async function provision(site: Site): Promise<TenantId> {
  const { cloudId, installationId } = SITES[site];
  const resolver = new TenancyTenantResolver({
    db: tdb.db,
    ids,
    outbox,
    clock,
    appId: FIT_TEST.appId,
    environment: 'development',
    dataRegion: 'aws:us-west-2',
  });
  const base = trustedContext();
  const tenantId = await resolver.resolve(
    { cloudId, environmentId: FIT_TEST.environmentId, installationId },
    {
      context: {
        workspace: 'LIVE',
        installationId,
        cloudId,
        environment: base.environment,
        principal: base.principal,
        surface: base.surface,
        tokens: base.tokens,
        correlationId: ids.next('cor'),
        locale: base.locale,
        timezone: base.timezone,
        receivedAt: base.receivedAt,
      },
      appId: FIT_TEST.appId,
      moduleType: 'jira:globalPage',
    },
  );
  if (tenantId === null) throw new Error(`no tenant provisioned for site ${site}`);
  return tenantId;
}

/**
 * A provisioned tenant with the mirrored data: the same accounts, role grants, role mapping and
 * group IDs on both sites, labelled with the site so a leaked row is recognizable. Keys only this
 * tenant uses: a custom role, a role mapping, a procedure-scoped SoD rule, a delegation and an
 * account. Ends with a policy version bump, as the IAM commands will.
 */
async function seed(site: Site): Promise<Tenant> {
  const { cloudId, installationId, sharedGroups, minIndependentApprovals } = SITES[site];
  const tenantId = await provision(site);
  // Both sites record a URL, so a null read of B's from A can only come from RLS.
  await sql('UPDATE public.tenants SET site_url = $2 WHERE id = $1', [
    tenantId,
    SITES[site].siteUrl,
  ]);
  const label = `(${site})`;
  const only = site.toLowerCase();
  const onlyHere = `557058:only-${only}`;
  const [installation] = await sql<{ id: PrefixedId<'ins'>; installation_context: string }>(
    'SELECT id, installation_context FROM public.tenant_installations WHERE tenant_id = $1',
    [tenantId],
  );
  if (installation === undefined) throw new Error(`no installation for site ${site}`);

  await sql(
    `UPDATE public.tenant_settings SET org_name = $2, publication_policy = $3 WHERE tenant_id = $1`,
    [
      tenantId,
      `Site ${site}`,
      JSON.stringify({ requireIndependentReview: true, minIndependentApprovals }),
    ],
  );
  for (const [accountId, name, groups] of [
    [ADMIN, 'Admin', []],
    [SHARED, 'Shared', sharedGroups],
    [OTHER, 'Other', []],
    [onlyHere, 'Only', []],
  ] as const) {
    await sql(
      `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status,
         display_name_cache, group_memberships)
       VALUES ($1, $2, 'atlassian', 'ACTIVE', $3, $4)`,
      [tenantId, accountId, `${name} ${label}`, memberships(groups)],
    );
  }

  const grant = (role: string, principalType: 'USER' | 'GROUP', principalId: string) =>
    sql(
      `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
         valid_from, granted_by, granted_at)
       SELECT $1, $2, r.id, $3, $4, $5, $6, now()
         FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $7`,
      [ids.next('rmb'), tenantId, principalType, principalId, VALID_FROM, BY_ADMIN, role],
    );
  await grant('ORG_ADMIN', 'USER', ADMIN);
  await grant('PUBLISHER_CONTROL_OWNER', 'USER', ADMIN);
  await grant('ORG_ADMIN', 'GROUP', G_ADMINS);
  await grant('APPROVER', 'GROUP', G_FINANCE);
  await grant('PARTICIPANT', 'USER', SHARED);

  const mapping = async (key: string, name: string) => {
    const id = ids.next('rmp');
    await sql(
      `INSERT INTO public.role_mappings (id, tenant_id, key, name, purpose, required_permissions,
         created_by)
       VALUES ($1, $2, $3, $4, 'APPROVAL', ARRAY['approval.decide'], $5)`,
      [id, tenantId, key, name, BY_ADMIN],
    );
    return id;
  };
  const mapMember = (
    mappingId: string,
    principalType: 'USER' | 'GROUP',
    principalId: string,
    displayName: string,
  ) =>
    sql(
      `INSERT INTO public.role_members (id, tenant_id, role_mapping_id, principal_type,
         principal_id, principal_display_cache, member_decision_grant, valid_from, granted_by,
         granted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
      [
        ids.next('rmb'),
        tenantId,
        mappingId,
        principalType,
        principalId,
        displayName,
        principalType === 'GROUP',
        VALID_FROM,
        BY_ADMIN,
      ],
    );
  const mappingId = await mapping(FINANCE, `Finance approvers ${label}`);
  await mapMember(mappingId, 'GROUP', G_FINANCE, `Finance ${label}`);
  await mapMember(mappingId, 'USER', SHARED, `Shared ${label}`);

  // Keys only this tenant uses.
  const onlyRole = ids.next('rol');
  await sql(
    `INSERT INTO public.roles (id, tenant_id, key, name, kind, permissions, created_by)
     VALUES ($1, $2, $3, $4, 'CUSTOM', $5, $6)`,
    [onlyRole, tenantId, `ONLY_${site}`, `Only ${label}`, GRANT_JSON, BY_ADMIN],
  );
  await sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       valid_from, granted_by, granted_at)
     VALUES ($1, $2, $3, 'USER', $4, $5, $6, now())`,
    [ids.next('rmb'), tenantId, onlyRole, onlyHere, VALID_FROM, BY_ADMIN],
  );
  await mapMember(
    await mapping(`only-${only}`, `Only ${label}`),
    'USER',
    onlyHere,
    `Only ${label}`,
  );
  await sql(
    `INSERT INTO public.sod_policies (id, tenant_id, rule_key, scope_kind, scope_id)
     VALUES ($1, $2, 'REQUESTER_SELF_APPROVAL', 'PROCEDURE', $3)`,
    [ids.next('sod'), tenantId, ids.next('prc')],
  );
  await sql(
    `INSERT INTO public.delegations (id, tenant_id, delegator_account_id, delegate_account_id,
       permissions, resource_scope, valid_from, valid_until, reason, created_by)
     VALUES ($1, $2, $3, $4, ARRAY['approval.decide'], '{"kind": "TENANT"}', $5, $6, $7, $8)`,
    [
      ids.next('dlg'),
      tenantId,
      SHARED,
      onlyHere,
      '2026-12-10T09:00:00.000Z',
      '2026-12-20T09:00:00.000Z',
      `Leave cover ${label}`,
      BY_ADMIN,
    ],
  );

  const version = await tdb.db.withTenantTx(
    trustedContext({ tenantId, cloudId, installationId, principal: user(ADMIN) }),
    {},
    (tx) =>
      bumpPolicyVersion(
        tx,
        { ids, outbox },
        {
          tenantId,
          cause: 'MEMBER_CHANGED',
          command: 'assignRole',
          correlationId: ids.next('cor'),
          createdBy: BY_ADMIN,
          now: clock.now(),
        },
      ),
  );
  // The sample workspace (migration 0032): a SAMPLE tenant of this one, the pointer to it and a
  // state row, so the raw SQL probes below find a row of each tenant in both tables.
  const sampleTenantId = ids.next('tnt');
  await sql(
    `INSERT INTO public.tenants (id, cloud_id, environment, provisioned_via, data_region, kind,
       sample_of_tenant_id)
     SELECT $1, $2, environment, 'SAMPLE_WORKSPACE', data_region, 'SAMPLE', id
       FROM public.tenants WHERE id = $3`,
    [sampleTenantId, `sample-${only.repeat(26)}`, tenantId],
  );
  await sql(
    `INSERT INTO public.sample_workspaces (tenant_id, sample_tenant_id, status, loaded_by, loaded_at)
     VALUES ($1, $2, 'READY', $3, now())`,
    [tenantId, sampleTenantId, ADMIN],
  );
  await sql('INSERT INTO public.sample_workspace_state (tenant_id) VALUES ($1)', [tenantId]);
  return {
    site,
    tenantId,
    cloudId,
    installationId,
    installationRowId: installation.id,
    installationContext: installation.installation_context,
    mappingId,
    policyVersionId: version.policyVersionId,
    onlyHere,
  };
}

// ---------------------------------------------------------------------------------------------
// The S03 tables

type S03Table = {
  readonly table: string;
  /** `id` for `tenants`, which RLS isolates by its own ID (S03-DR-011). */
  readonly tenantColumn: 'id' | 'tenant_id';
  /** Selects rows of both tenants by a key they share. */
  readonly sameKey: string;
  /** A column `pos_app` may set, for the update probes. */
  readonly touch: string;
  /** A valid new row of tenant `t`, for the insert probe. */
  readonly row: (t: Tenant) => Readonly<Record<string, unknown>>;
};

/** Every table the tenancy and IAM migrations create; the guard below keeps the list complete. */
const S03_TABLES: readonly S03Table[] = [
  {
    table: 'public.tenants',
    tenantColumn: 'id',
    sameKey: `environment = 'development' AND kind = 'LIVE'`,
    touch: 'updated_at',
    row: () => ({
      id: ids.next('tnt'),
      cloud_id: 'cloud-probe',
      environment: 'development',
      provisioned_via: 'FIRST_INVOCATION',
      data_region: 'aws:us-west-2',
    }),
  },
  {
    table: 'public.tenant_installations',
    tenantColumn: 'tenant_id',
    sameKey: `product = 'JIRA'`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('ins'),
      tenant_id: t.tenantId,
      installation_id: 'installation-probe',
      installation_context: 'ari:cloud:platform::site/cloud-probe',
      product: 'CONFLUENCE',
      app_id: FIT_TEST.appId,
      environment_id: FIT_TEST.environmentId,
      environment_type: 'development',
      provisioned_via: 'FIRST_INVOCATION',
    }),
  },
  {
    table: 'public.tenant_settings',
    tenantColumn: 'tenant_id',
    sameKey: `default_language = 'en'`,
    touch: 'updated_at',
    row: (t) => ({ tenant_id: t.tenantId, demo_data_enabled: true }),
  },
  {
    table: 'public.tenant_users',
    tenantColumn: 'tenant_id',
    sameKey: `account_id = ${lit(SHARED)}`,
    touch: 'updated_at',
    row: (t) => ({ tenant_id: t.tenantId, account_id: '557058:probe', account_type: 'atlassian' }),
  },
  {
    table: 'public.roles',
    tenantColumn: 'tenant_id',
    sameKey: `key = 'ORG_ADMIN'`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('rol'),
      tenant_id: t.tenantId,
      key: 'PROBE',
      name: 'Probe',
      kind: 'CUSTOM',
      permissions: GRANT_JSON,
      created_by: BY_ADMIN,
    }),
  },
  {
    table: 'public.role_mappings',
    tenantColumn: 'tenant_id',
    sameKey: `key = ${lit(FINANCE)}`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('rmp'),
      tenant_id: t.tenantId,
      key: 'probe',
      name: 'Probe',
      required_permissions: ['approval.decide'],
      created_by: BY_ADMIN,
    }),
  },
  {
    table: 'public.role_members',
    tenantColumn: 'tenant_id',
    sameKey: `principal_id = ${lit(SHARED)}`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('rmb'),
      tenant_id: t.tenantId,
      role_mapping_id: t.mappingId,
      principal_type: 'USER',
      principal_id: '557058:probe',
      granted_by: BY_ADMIN,
      granted_at: NOW,
    }),
  },
  {
    table: 'public.sod_policies',
    tenantColumn: 'tenant_id',
    sameKey: `rule_key = 'REQUESTER_SELF_APPROVAL' AND scope_kind = 'TENANT'`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('sod'),
      tenant_id: t.tenantId,
      rule_key: 'AUTHOR_SELF_PUBLISH',
      scope_kind: 'PROCEDURE',
      scope_id: ids.next('prc'),
    }),
  },
  {
    table: 'public.delegations',
    tenantColumn: 'tenant_id',
    sameKey: `delegator_account_id = ${lit(SHARED)}`,
    touch: 'updated_at',
    row: (t) => ({
      id: ids.next('dlg'),
      tenant_id: t.tenantId,
      delegator_account_id: SHARED,
      delegate_account_id: '557058:probe',
      permissions: ['approval.decide'],
      resource_scope: '{"kind": "TENANT"}',
      valid_from: NOW,
      valid_until: '2026-12-12T09:00:00.000Z',
      reason: 'Probe',
      created_by: BY_ADMIN,
    }),
  },
  {
    table: 'public.authorization_policy_versions',
    tenantColumn: 'tenant_id',
    sameKey: 'version_no = 1',
    // Insert-only: pos_app may update nothing.
    touch: 'cause',
    row: (t) => ({
      id: ids.next('apv'),
      tenant_id: t.tenantId,
      version_no: 99,
      content_hash: `sha256:${'0'.repeat(64)}`,
      content: '{}',
      cause: 'ROLE_CHANGED',
      caused_by_command: 'assignRole',
      correlation_id: ids.next('cor'),
      created_by: BY_ADMIN,
    }),
  },
  {
    table: 'public.sample_workspaces',
    tenantColumn: 'tenant_id',
    sameKey: `status = 'READY'`,
    touch: 'updated_at',
    row: (t) => ({
      tenant_id: t.tenantId,
      sample_tenant_id: t.tenantId,
      status: 'LOADING',
      loaded_by: ADMIN,
    }),
  },
  {
    table: 'public.sample_workspace_state',
    tenantColumn: 'tenant_id',
    sameKey: 'sop_page_version = 1',
    touch: 'updated_at',
    row: (t) => ({ tenant_id: t.tenantId }),
  },
];

/** Kernel tables S03 services write through (outbox events, audit). */
const KERNEL_TABLES = ['kernel.audit_events', 'kernel.outbox_events'] as const;

/** Every row of the tenant in the S03 tables, the audit and the outbox, as the superuser sees it. */
async function rowsOf(t: Tenant): Promise<Record<string, unknown[]>> {
  const tables = [
    ...S03_TABLES.map(({ table, tenantColumn }) => [table, tenantColumn] as const),
    ...KERNEL_TABLES.map((table) => [table, 'tenant_id'] as const),
  ];
  const rows: Record<string, unknown[]> = {};
  for (const [table, column] of tables) {
    const found = await sql<{ row: unknown }>(
      `SELECT to_jsonb(t) AS row FROM ${table} t WHERE t.${column} = $1
        ORDER BY to_jsonb(t)::text`,
      [t.tenantId],
    );
    rows[table] = found.map((r) => r.row);
  }
  return rows;
}

/** Switches RLS on the S03 tables, so the statements' own tenant predicate is all that is left. */
async function setRls(enabled: boolean): Promise<void> {
  const action = enabled ? 'ENABLE' : 'DISABLE';
  await sql(
    S03_TABLES.map(({ table }) => `ALTER TABLE ${table} ${action} ROW LEVEL SECURITY;`).join('\n'),
  );
}

/** The IDs of the tenant's rows in an S03 table. */
async function idsOf(table: string, t: Tenant, where = 'true'): Promise<string[]> {
  const rows = await sql<{ id: string }>(
    `SELECT id FROM public.${table} WHERE tenant_id = $1 AND ${where} ORDER BY id`,
    [t.tenantId],
  );
  return rows.map((r) => r.id);
}

const sorted = (values: Iterable<string>) => [...values].sort();

async function existingKeys(table: 'roles' | 'role_mappings', t: Tenant): Promise<string[]> {
  const rows = await sql<{ key: string }>(`SELECT key FROM public.${table} WHERE tenant_id = $1`, [
    t.tenantId,
  ]);
  return rows.map((r) => r.key);
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  clock = new FixedClock(NOW);
  a = await seed('A');
  b = await seed('B');
});

describe('the mirrored tenants', () => {
  it('hold the same keys under different rows, and the shared account in both', async () => {
    expect(a.tenantId).not.toBe(b.tenantId);
    expect(sorted(await existingKeys('roles', a))).toEqual(
      sorted([...TEMPLATE_ROLE_SEEDS.map((s) => s.key), 'ONLY_A']),
    );
    const mappings = await sql<{ tenant_id: string; id: string }>(
      'SELECT tenant_id, id FROM public.role_mappings WHERE key = $1 ORDER BY tenant_id',
      [FINANCE],
    );
    expect(mappings).toEqual(
      [
        { tenant_id: a.tenantId, id: a.mappingId },
        { tenant_id: b.tenantId, id: b.mappingId },
      ].sort((x, y) => x.tenant_id.localeCompare(y.tenant_id)),
    );
    const shared = await sql<{ tenant_id: string; display_name_cache: string }>(
      'SELECT tenant_id, display_name_cache FROM public.tenant_users WHERE account_id = $1',
      [SHARED],
    );
    expect(sorted(shared.map((r) => `${r.tenant_id}:${r.display_name_cache}`))).toEqual(
      sorted([`${a.tenantId}:Shared (A)`, `${b.tenantId}:Shared (B)`]),
    );
    expect(a.policyVersionId).not.toBe(b.policyVersionId);
  });
});

// ---------------------------------------------------------------------------------------------
// S03-AC-005: repository methods

/** What a case gets: both tenants, and transactions bound to tenant A as the app runs them. */
type Probe = {
  readonly a: Tenant;
  readonly b: Tenant;
  readonly inA: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
};

type RepositoryCase = {
  /** `<module>/infra/<file>#<export>`. */
  readonly fn: string;
  /** Superuser setup before tenant B's rows are snapshotted. */
  readonly arrange?: (p: Probe) => Promise<unknown>;
  /** RLS forced; the method is handed tenant B's tenant ID and keys. */
  readonly rls: (p: Probe) => Promise<void>;
  /** RLS off; the method is handed tenant A's ID and B's other keys: its own predicate decides. */
  readonly app: (p: Probe) => Promise<void>;
};

/** `new row violates row-level security policy`. */
const RLS_REFUSAL = {
  code: '42501',
  message: expect.stringContaining('row-level security') as unknown,
};

const claimInstallation = (tx: Tx, site: Tenant, installationOf: Tenant) =>
  provisionInstallation(tx, {
    tenantId: ids.next('tnt'),
    cloudId: site.cloudId,
    environment: 'development',
    dataRegion: 'aws:us-west-2',
    siteUrl: null,
    installationRowId: ids.next('ins'),
    installationId: installationOf.installationId,
    installationContext: installationOf.installationContext,
    product: 'JIRA',
    appId: FIT_TEST.appId,
    environmentId: FIT_TEST.environmentId,
    appVersion: null,
    apiBaseUrl: null,
    provisionedVia: 'FIRST_INVOCATION',
  });

/**
 * The resolver functions run before a tenant is bound and answer identity columns only (S03-DR-011):
 * they never resolve an installation under another site's context, and never move an
 * installation to another tenant. RLS does not apply to them, so both layers run the same checks.
 */
async function resolverChecks({ a, b, inA }: Probe): Promise<void> {
  expect(await inA((tx) => resolveInstallation(tx, b.installationId, a.installationContext))).toBe(
    null,
  );
  expect(await inA((tx) => resolveInstallation(tx, a.installationId, b.installationContext))).toBe(
    null,
  );
}

async function provisioningChecks({ a, b, inA }: Probe): Promise<void> {
  const otherTenant = { code: 'P0001', message: 'POS_INSTALLATION_OF_OTHER_TENANT' };
  await expect(inA((tx) => claimInstallation(tx, b, a))).rejects.toMatchObject(otherTenant);
  await expect(inA((tx) => claimInstallation(tx, a, b))).rejects.toMatchObject(otherTenant);
}

const versionRow = (t: Tenant, versionNo: number) => ({
  id: ids.next('apv'),
  tenantId: t.tenantId,
  versionNo,
  contentHash: `sha256:${'c'.repeat(64)}`,
  content: '{}',
  contentGzip: null,
  cause: 'MEMBER_CHANGED' as const,
  causedByCommand: 'assignRole',
  correlationId: ids.next('cor'),
  createdBy: BY_ADMIN,
});

const PROCESS_ANALYST = TEMPLATE_ROLE_SEEDS.find((s) => s.key === 'PROCESS_ANALYST');
const DISTINCT_APPROVERS = DEFAULT_SOD_POLICIES.find((s) => s.ruleKey === 'DISTINCT_APPROVERS');
if (PROCESS_ANALYST === undefined || DISTINCT_APPROVERS === undefined) {
  throw new Error('seed defaults changed: pick another template role or SoD rule');
}
const templateRole = (t: Tenant) => ({
  id: ids.next('rol'),
  tenantId: t.tenantId,
  seed: PROCESS_ANALYST,
  templateVersion: 1,
  createdBy: BY_ADMIN,
  now: NOW,
});
const sodPolicy = (t: Tenant) => ({
  id: ids.next('sod'),
  tenantId: t.tenantId,
  seed: DISTINCT_APPROVERS,
  now: NOW,
});
const removeProcessAnalyst = ({ a }: Probe) =>
  sql(`DELETE FROM public.roles WHERE tenant_id = $1 AND key = 'PROCESS_ANALYST'`, [a.tenantId]);
const removeDistinctApprovers = ({ a }: Probe) =>
  sql(
    `DELETE FROM public.sod_policies
      WHERE tenant_id = $1 AND rule_key = 'DISTINCT_APPROVERS' AND scope_kind = 'TENANT'`,
    [a.tenantId],
  );

/** Group memberships that would make the shared account an administrator. */
const hijack = {
  groupIds: [G_ADMINS],
  syncedAt: NOW,
  truncated: false,
  source: 'GATEWAY',
} as const;

async function storedUser(t: Tenant, accountId: string) {
  const [row] = await sql<{ display_name_cache: string | null; group_memberships: unknown }>(
    `SELECT display_name_cache, group_memberships FROM public.tenant_users
      WHERE tenant_id = $1 AND account_id = $2`,
    [t.tenantId, accountId],
  );
  return row;
}

async function roleIdOf(t: Tenant, key: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    'SELECT id FROM public.roles WHERE tenant_id = $1 AND key = $2',
    [t.tenantId, key],
  );
  if (row === undefined) throw new Error(`site ${t.site} has no role ${key}`);
  return row.id;
}

/** The tenant's assignment of `roleKey` to the user `accountId`. */
async function assignmentIdOf(t: Tenant, roleKey: string, accountId: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `SELECT m.id FROM public.role_members m
       JOIN public.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      WHERE m.tenant_id = $1 AND r.key = $2 AND m.principal_type = 'USER'
        AND m.principal_id = $3`,
    [t.tenantId, roleKey, accountId],
  );
  if (row === undefined) throw new Error(`site ${t.site} has no ${roleKey} of ${accountId}`);
  return row.id;
}

/** The tenant's role assignments (mapping members are not), by ID. */
const roleAssignmentIds = (t: Tenant) => idsOf('role_members', t, 'role_id IS NOT NULL');

/** A new assignment of `roleId` to the account no tenant has granted anything: OTHER. */
const newAssignment = (roleId: string) => ({
  id: ids.next('rmb'),
  roleId,
  principalType: 'USER' as const,
  principalId: OTHER,
  scopeKind: 'TENANT' as const,
  scopeId: null,
  displayName: 'Other',
  validFrom: NOW,
  validUntil: null,
  grantedBy: BY_ADMIN,
  now: NOW,
});

const revocation = { revision: 1, revokedBy: BY_ADMIN, reason: 'Cross-tenant probe', now: NOW };

/** The member `principalId` of the tenant's `finance-approvers`. */
async function mappingMemberIdOf(t: Tenant, principalId: string): Promise<string> {
  const [row] = await sql<{ id: string }>(
    `SELECT id FROM public.role_members
      WHERE tenant_id = $1 AND role_mapping_id = $2 AND principal_id = $3`,
    [t.tenantId, t.mappingId, principalId],
  );
  if (row === undefined) throw new Error(`site ${t.site} has no ${FINANCE} member ${principalId}`);
  return row.id;
}

/** A new task mapping under `key`. */
const newMapping = (key: string) => ({
  id: ids.next('rmp'),
  key,
  name: 'Probe',
  description: '',
  purpose: 'TASK' as const,
  requiredPermissions: [],
  createdBy: BY_ADMIN,
  now: NOW,
});

/** Archives a mapping at the revision both tenants' mappings start at. */
const archiving = {
  revision: 1,
  values: {
    name: 'Archived',
    description: '',
    purpose: 'APPROVAL' as const,
    requiredPermissions: ['approval.decide'],
    status: 'ARCHIVED' as const,
  },
  now: NOW,
};

const financeGroup = (mappingId: string) => ({
  mappingId,
  principalType: 'GROUP' as const,
  principalId: G_FINANCE,
});

/** A new member of `mappingId`: OTHER, whom no mapping has. */
const newMappingMember = (mappingId: string) => ({
  id: ids.next('rmb'),
  mappingId,
  principalType: 'USER' as const,
  principalId: OTHER,
  memberDecisionGrant: false,
  validFrom: NOW,
  validUntil: null,
  grantedBy: BY_ADMIN,
  now: NOW,
});

/** A settings update at the revision both tenants' settings start at. */
const renaming = {
  revision: 1,
  values: { orgName: 'Renamed', timezone: 'Asia/Kolkata' },
  now: NOW,
};

const adminTarget = (roleId: string) => ({
  roleId,
  principalType: 'USER' as const,
  principalId: ADMIN,
  scopeKind: 'TENANT' as const,
  scopeId: null,
});

/** Every S03 repository export, as each layer drives it under tenant A. */
function repositoryCases(): readonly RepositoryCase[] {
  return [
    {
      fn: 'tenancy/infra/tenancy-repository#resolveInstallation',
      rls: resolverChecks,
      app: resolverChecks,
    },
    {
      fn: 'tenancy/infra/tenancy-repository#provisionInstallation',
      rls: provisioningChecks,
      app: provisioningChecks,
    },
    {
      fn: 'tenancy/infra/tenancy-repository#ensureTenantSettings',
      arrange: ({ a }) =>
        sql('DELETE FROM public.tenant_settings WHERE tenant_id = $1', [a.tenantId]),
      rls: async ({ b, inA }) => {
        await expect(
          inA((tx) => ensureTenantSettings(tx, b.tenantId, 'production')),
        ).rejects.toMatchObject(RLS_REFUSAL);
      },
      app: async ({ a, inA }) => {
        await inA((tx) => ensureTenantSettings(tx, a.tenantId, 'development'));
        expect(
          await sql('SELECT org_name FROM public.tenant_settings WHERE tenant_id = $1', [
            a.tenantId,
          ]),
        ).toEqual([{ org_name: '' }]);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#activateTenant',
      arrange: ({ a, b }) =>
        sql(`UPDATE public.tenants SET status = 'PROVISIONING' WHERE id IN ($1, $2)`, [
          a.tenantId,
          b.tenantId,
        ]),
      rls: async ({ b, inA }) => {
        await expect(inA((tx) => activateTenant(tx, b.tenantId, NOW))).rejects.toThrow();
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => activateTenant(tx, a.tenantId, NOW))).toBe(true);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#provisionSampleTenant',
      arrange: ({ a }) =>
        sql(`UPDATE public.tenants SET status = 'ACTIVE' WHERE id = $1`, [a.tenantId]),
      // The function takes its owner from the bound tenant: A can only ever create a sample of A.
      rls: async ({ a, inA }) => {
        const id = await inA((tx) =>
          provisionSampleTenant(tx, {
            tenantId: ids.next('tnt'),
            cloudId: `sample-${'r'.repeat(26)}`,
          }),
        );
        expect(
          await sql('SELECT sample_of_tenant_id AS owner FROM public.tenants WHERE id = $1', [id]),
        ).toEqual([{ owner: a.tenantId }]);
      },
      app: async ({ a, inA }) => {
        const id = await inA((tx) =>
          provisionSampleTenant(tx, {
            tenantId: ids.next('tnt'),
            cloudId: `sample-${'p'.repeat(26)}`,
          }),
        );
        expect(
          await sql('SELECT sample_of_tenant_id AS owner FROM public.tenants WHERE id = $1', [id]),
        ).toEqual([{ owner: a.tenantId }]);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#readTenantKind',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readTenantKind(tx, b.tenantId))).toBeNull();
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readTenantKind(tx, a.tenantId))).toEqual({
          kind: 'LIVE',
          sampleOf: null,
        });
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#retireSampleTenant',
      rls: async ({ a, b, inA }) => {
        const [sample] = await sql<{ id: string }>(
          'SELECT sample_tenant_id AS id FROM public.sample_workspaces WHERE tenant_id = $1',
          [b.tenantId],
        );
        expect(
          await inA((tx) =>
            retireSampleTenant(tx, {
              tenantId: sample?.id as TenantId,
              supersededBy: a.tenantId,
              now: NOW,
            }),
          ),
        ).toBe(false);
      },
      app: async ({ a, inA }) => {
        // A live tenant is never retired as a sample.
        expect(
          await inA((tx) =>
            retireSampleTenant(tx, { tenantId: a.tenantId, supersededBy: a.tenantId, now: NOW }),
          ),
        ).toBe(false);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#touchLastSeen',
      arrange: () => sql('UPDATE public.tenant_installations SET last_seen_at = NULL'),
      rls: async ({ b, inA }) => {
        await inA((tx) => touchLastSeen(tx, b.tenantId, b.installationRowId, NOW));
      },
      app: async ({ a, b, inA }) => {
        await inA((tx) => touchLastSeen(tx, a.tenantId, b.installationRowId, NOW));
        await inA((tx) => touchLastSeen(tx, a.tenantId, a.installationRowId, NOW));
        expect(
          await sql<{ seen: boolean }>(
            'SELECT last_seen_at IS NOT NULL AS seen FROM public.tenant_installations WHERE id = $1',
            [a.installationRowId],
          ),
        ).toEqual([{ seen: true }]);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#readInstallationDetails',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readInstallationDetails(tx, b.tenantId))).toBeNull();
      },
      app: async ({ a, inA }) => {
        const details = await inA((tx) => readInstallationDetails(tx, a.tenantId));
        expect(details).toMatchObject({ tenantId: a.tenantId, cloudId: a.cloudId });
        expect(details?.installations.map((i) => i.id)).toEqual([a.installationRowId]);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#readTenantSiteUrl',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readTenantSiteUrl(tx, b.tenantId))).toBeNull();
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readTenantSiteUrl(tx, a.tenantId))).toBe(SITES.A.siteUrl);
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#readTenantSettings',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readTenantSettings(tx, b.tenantId))).toBeNull();
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readTenantSettings(tx, a.tenantId))).toMatchObject({
          orgName: 'Site A',
          publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
          revision: 1,
        });
      },
    },
    {
      fn: 'tenancy/infra/tenancy-repository#writeTenantSettings',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => writeTenantSettings(tx, b.tenantId, renaming))).toBeNull();
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => writeTenantSettings(tx, a.tenantId, renaming))).toMatchObject({
          orgName: 'Renamed',
          timezone: 'Asia/Kolkata',
          revision: 2,
        });
        // At a revision the row no longer has, nothing is written.
        expect(await inA((tx) => writeTenantSettings(tx, a.tenantId, renaming))).toBeNull();
      },
    },
    {
      fn: 'iam/infra/policy-repository#lockTenantPolicy',
      rls: async ({ b, inA }) => {
        await expect(inA((tx) => lockTenantPolicy(tx, b.tenantId))).rejects.toMatchObject({
          invariant: 'iam.tenant_missing',
        });
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => lockTenantPolicy(tx, a.tenantId))).toMatchObject({
          versionId: a.policyVersionId,
          versionNo: 2,
        });
      },
    },
    {
      fn: 'iam/infra/policy-repository#readPolicyPointer',
      rls: async ({ b, inA }) => {
        for (const lock of ['SHARE', 'NONE'] as const) {
          await expect(inA((tx) => readPolicyPointer(tx, b.tenantId, lock))).rejects.toMatchObject({
            invariant: 'iam.tenant_missing',
          });
        }
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readPolicyPointer(tx, a.tenantId, 'SHARE'))).toEqual({
          status: 'ACTIVE',
          templateVersion: 1,
          versionId: a.policyVersionId,
          versionNo: 2,
        });
      },
    },
    {
      fn: 'iam/infra/policy-repository#versionHash',
      rls: async ({ b, inA }) => {
        await expect(inA((tx) => versionHash(tx, b.tenantId, b.policyVersionId))).rejects.toThrow();
      },
      app: async ({ a, b, inA }) => {
        await expect(inA((tx) => versionHash(tx, a.tenantId, b.policyVersionId))).rejects.toThrow();
        const [stored] = await sql<{ content_hash: string }>(
          'SELECT content_hash FROM public.authorization_policy_versions WHERE id = $1',
          [a.policyVersionId],
        );
        expect(await inA((tx) => versionHash(tx, a.tenantId, a.policyVersionId))).toBe(
          stored?.content_hash,
        );
      },
    },
    {
      fn: 'iam/infra/policy-repository#loadPolicyRows',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => loadPolicyRows(tx, b.tenantId, 1))).toEqual({
          tenantId: b.tenantId,
          templateVersion: 1,
          roles: [],
          roleMappings: [],
          members: [],
          sodPolicies: [],
          delegations: [],
          appContextGrants: [],
          publicationPolicy: DEFAULT_PUBLICATION_POLICY,
        });
      },
      app: async ({ a, inA }) => {
        const rows = await inA((tx) => loadPolicyRows(tx, a.tenantId, 1));
        expect(sorted(rows.roles.map((r) => r.id))).toEqual(await idsOf('roles', a));
        expect(sorted(rows.roleMappings.map((m) => m.id))).toEqual(await idsOf('role_mappings', a));
        expect(sorted(rows.members.map((m) => m.id))).toEqual(await idsOf('role_members', a));
        expect(sorted(rows.delegations.map((d) => d.id))).toEqual(await idsOf('delegations', a));
        const scopes = await sql<{ scope_id: string }>(
          `SELECT scope_id FROM public.sod_policies WHERE tenant_id = $1 AND scope_kind = 'PROCEDURE'`,
          [a.tenantId],
        );
        expect(
          rows.sodPolicies.flatMap((p) => (p.scope.kind === 'PROCEDURE' ? [p.scope.id] : [])),
        ).toEqual(scopes.map((s) => s.scope_id));
        expect(rows.sodPolicies).toHaveLength(DEFAULT_SOD_POLICIES.length + 1);
        expect(rows.publicationPolicy.minIndependentApprovals).toBe(1);
      },
    },
    {
      fn: 'iam/infra/policy-repository#writePolicyVersion',
      rls: async ({ b, inA }) => {
        await expect(
          inA((tx) => writePolicyVersion(tx, versionRow(b, 3), 1, NOW)),
        ).rejects.toMatchObject(RLS_REFUSAL);
      },
      app: async ({ a, inA }) => {
        const row = versionRow(a, 3);
        await inA(async (tx) => {
          const pointer = await lockTenantPolicy(tx, a.tenantId);
          await writePolicyVersion(tx, row, pointer.revision, NOW);
        });
        expect(
          await sql('SELECT current_policy_version_id AS id FROM public.tenants WHERE id = $1', [
            a.tenantId,
          ]),
        ).toEqual([{ id: row.id }]);
      },
    },
    {
      // NOTIFY carries `<tenantId>:<versionNo>` and touches no row; a listener only drops a cache
      // entry (T03-023).
      fn: 'iam/infra/policy-repository#notifyPolicyChanged',
      rls: async ({ b, inA }) => {
        await inA((tx) => notifyPolicyChanged(tx, b.tenantId, 3));
      },
      app: async ({ a, inA }) => {
        await inA((tx) => notifyPolicyChanged(tx, a.tenantId, 3));
      },
    },
    {
      fn: 'iam/infra/policy-repository#existingRoleKeys',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => existingRoleKeys(tx, b.tenantId))).toEqual(new Set());
      },
      app: async ({ a, inA }) => {
        const keys = await inA((tx) => existingRoleKeys(tx, a.tenantId));
        expect(sorted(keys)).toEqual(sorted(await existingKeys('roles', a)));
        expect(keys.has('ONLY_B')).toBe(false);
      },
    },
    {
      fn: 'iam/infra/policy-repository#insertTemplateRoles',
      arrange: removeProcessAnalyst,
      rls: async ({ b, inA }) => {
        await expect(inA((tx) => insertTemplateRoles(tx, [templateRole(b)]))).rejects.toMatchObject(
          RLS_REFUSAL,
        );
      },
      app: async ({ a, inA }) => {
        const row = templateRole(a);
        await inA((tx) => insertTemplateRoles(tx, [row]));
        expect(await idsOf('roles', a, `key = 'PROCESS_ANALYST'`)).toEqual([row.id]);
      },
    },
    {
      fn: 'iam/infra/policy-repository#existingTenantSodRules',
      // Tenant B keeps the rule tenant A lost, so a leaked row would bring it back.
      arrange: removeDistinctApprovers,
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => existingTenantSodRules(tx, b.tenantId))).toEqual(new Set());
      },
      app: async ({ a, inA }) => {
        const rules = await inA((tx) => existingTenantSodRules(tx, a.tenantId));
        expect(rules.size).toBe(DEFAULT_SOD_POLICIES.length - 1);
        expect(rules.has('DISTINCT_APPROVERS')).toBe(false);
      },
    },
    {
      fn: 'iam/infra/policy-repository#insertTenantSodPolicies',
      arrange: removeDistinctApprovers,
      rls: async ({ b, inA }) => {
        await expect(
          inA((tx) => insertTenantSodPolicies(tx, [sodPolicy(b)])),
        ).rejects.toMatchObject(RLS_REFUSAL);
      },
      app: async ({ a, inA }) => {
        const row = sodPolicy(a);
        await inA((tx) => insertTenantSodPolicies(tx, [row]));
        expect(await idsOf('sod_policies', a, `rule_key = 'DISTINCT_APPROVERS'`)).toEqual([row.id]);
      },
    },
    {
      fn: 'iam/infra/directory-repository#readDirectoryEntry',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readDirectoryEntry(tx, b.tenantId, SHARED))).toBeNull();
        expect(await inA((tx) => readDirectoryEntry(tx, b.tenantId, b.onlyHere))).toBeNull();
      },
      app: async ({ a, b, inA }) => {
        expect(await inA((tx) => readDirectoryEntry(tx, a.tenantId, SHARED))).toMatchObject({
          groupMemberships: { groupIds: [G_FINANCE] },
        });
        expect(await inA((tx) => readDirectoryEntry(tx, a.tenantId, b.onlyHere))).toBeNull();
      },
    },
    {
      fn: 'iam/infra/directory-repository#insertDirectoryEntry',
      rls: async ({ b, inA }) => {
        for (const accountId of ['557058:newcomer', SHARED]) {
          const entry = { accountId, accountType: 'atlassian', status: 'ACTIVE', displayName: 'X' };
          await expect(
            inA((tx) => insertDirectoryEntry(tx, b.tenantId, entry)),
          ).rejects.toMatchObject(RLS_REFUSAL);
        }
      },
      app: async ({ a, b, inA }) => {
        for (const accountId of [b.onlyHere, SHARED]) {
          await inA((tx) =>
            insertDirectoryEntry(tx, a.tenantId, {
              accountId,
              accountType: 'atlassian',
              status: 'ACTIVE',
              displayName: 'Joined (A)',
            }),
          );
        }
        expect((await storedUser(a, b.onlyHere))?.display_name_cache).toBe('Joined (A)');
        expect((await storedUser(a, SHARED))?.display_name_cache).toBe('Shared (A)');
      },
    },
    {
      fn: 'iam/infra/directory-repository#writeGroupMemberships',
      rls: async ({ b, inA }) => {
        await inA((tx) => writeGroupMemberships(tx, b.tenantId, SHARED, hijack));
      },
      app: async ({ a, inA }) => {
        await inA((tx) => writeGroupMemberships(tx, a.tenantId, SHARED, hijack));
        expect((await storedUser(a, SHARED))?.group_memberships).toEqual(hijack);
      },
    },
    {
      fn: 'iam/infra/directory-repository#readDirectoryRecords',
      rls: async ({ b, inA }) => {
        expect(
          await inA((tx) => readDirectoryRecords(tx, b.tenantId, [SHARED, ADMIN, b.onlyHere])),
        ).toEqual(new Map());
      },
      app: async ({ a, b, inA }) => {
        const records = await inA((tx) =>
          readDirectoryRecords(tx, a.tenantId, [SHARED, ADMIN, a.onlyHere, b.onlyHere]),
        );
        expect(new Map([...records].map(([id, r]) => [id, r.displayName]))).toEqual(
          new Map([
            [SHARED, 'Shared (A)'],
            [ADMIN, 'Admin (A)'],
            [a.onlyHere, 'Only (A)'],
          ]),
        );
      },
    },
    {
      fn: 'iam/infra/directory-repository#readMemberDisplayNames',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readMemberDisplayNames(tx, b.tenantId, b.mappingId))).toEqual(
          new Map(),
        );
      },
      app: async ({ a, b, inA }) => {
        expect(await inA((tx) => readMemberDisplayNames(tx, a.tenantId, b.mappingId))).toEqual(
          new Map(),
        );
        expect(await inA((tx) => readMemberDisplayNames(tx, a.tenantId, a.mappingId))).toEqual(
          new Map([
            [`GROUP:${G_FINANCE}`, 'Finance (A)'],
            [`USER:${SHARED}`, 'Shared (A)'],
          ]),
        );
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#readRoles',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => readRoles(tx, b.tenantId, { includeArchived: true }))).toEqual([]);
      },
      app: async ({ a, inA }) => {
        const roles = await inA((tx) => readRoles(tx, a.tenantId, { includeArchived: true }));
        expect(sorted(roles.map((r) => r.id))).toEqual(await idsOf('roles', a));
        expect(roles.map((r) => r.key)).not.toContain('ONLY_B');
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#readRoleByKey',
      rls: async ({ b, inA }) => {
        for (const key of ['ORG_ADMIN', 'ONLY_B']) {
          expect(await inA((tx) => readRoleByKey(tx, b.tenantId, key))).toBeNull();
        }
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readRoleByKey(tx, a.tenantId, 'ONLY_B'))).toBeNull();
        expect((await inA((tx) => readRoleByKey(tx, a.tenantId, 'ORG_ADMIN')))?.id).toBe(
          await roleIdOf(a, 'ORG_ADMIN'),
        );
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#countEffectiveAssignments',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => countEffectiveAssignments(tx, b.tenantId, NOW))).toEqual(
          new Map(),
        );
      },
      app: async ({ a, inA }) => {
        const counted = await inA((tx) => countEffectiveAssignments(tx, a.tenantId, NOW));
        const stored = await sql<{ role_id: string; n: number }>(
          `SELECT role_id, count(*)::int AS n FROM public.role_members
            WHERE tenant_id = $1 AND role_id IS NOT NULL GROUP BY role_id`,
          [a.tenantId],
        );
        expect(counted).toEqual(new Map(stored.map((r) => [r.role_id, r.n])));
        expect(counted.get(await roleIdOf(a, 'ORG_ADMIN'))).toBe(2);
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#readAssignment',
      rls: async ({ b, inA }) => {
        const id = await assignmentIdOf(b, 'ORG_ADMIN', ADMIN);
        expect(await inA((tx) => readAssignment(tx, b.tenantId, id))).toBeNull();
      },
      app: async ({ a, b, inA }) => {
        const ofB = await assignmentIdOf(b, 'ORG_ADMIN', ADMIN);
        expect(await inA((tx) => readAssignment(tx, a.tenantId, ofB))).toBeNull();
        const ofA = await assignmentIdOf(a, 'ORG_ADMIN', ADMIN);
        expect(await inA((tx) => readAssignment(tx, a.tenantId, ofA))).toMatchObject({
          roleKey: 'ORG_ADMIN',
          principalId: ADMIN,
          displayName: 'Admin (A)',
        });
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#findActiveAssignment',
      rls: async ({ b, inA }) => {
        const target = adminTarget(await roleIdOf(b, 'ORG_ADMIN'));
        expect(await inA((tx) => findActiveAssignment(tx, b.tenantId, target))).toBeNull();
      },
      app: async ({ a, b, inA }) => {
        const ofB = adminTarget(await roleIdOf(b, 'ORG_ADMIN'));
        expect(await inA((tx) => findActiveAssignment(tx, a.tenantId, ofB))).toBeNull();
        const ofA = adminTarget(await roleIdOf(a, 'ORG_ADMIN'));
        expect((await inA((tx) => findActiveAssignment(tx, a.tenantId, ofA)))?.id).toBe(
          await assignmentIdOf(a, 'ORG_ADMIN', ADMIN),
        );
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#insertAssignment',
      rls: async ({ b, inA }) => {
        const row = newAssignment(await roleIdOf(b, 'APPROVER'));
        await expect(inA((tx) => insertAssignment(tx, b.tenantId, row))).rejects.toMatchObject(
          RLS_REFUSAL,
        );
      },
      app: async ({ a, b, inA }) => {
        const ofB = newAssignment(await roleIdOf(b, 'APPROVER'));
        await expect(inA((tx) => insertAssignment(tx, a.tenantId, ofB))).rejects.toMatchObject({
          code: '23503',
          constraint: 'role_members_role_fk',
        });
        const row = newAssignment(await roleIdOf(a, 'APPROVER'));
        expect(await inA((tx) => insertAssignment(tx, a.tenantId, row))).toBe(true);
        expect(await idsOf('role_members', a, `principal_id = ${lit(OTHER)}`)).toEqual([row.id]);
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#revokeAssignment',
      rls: async ({ b, inA }) => {
        const id = await assignmentIdOf(b, 'PARTICIPANT', SHARED);
        expect(await inA((tx) => revokeAssignment(tx, b.tenantId, id, revocation))).toBe(false);
      },
      app: async ({ a, b, inA }) => {
        const ofB = await assignmentIdOf(b, 'PARTICIPANT', SHARED);
        expect(await inA((tx) => revokeAssignment(tx, a.tenantId, ofB, revocation))).toBe(false);
        const ofA = await assignmentIdOf(a, 'PARTICIPANT', SHARED);
        expect(await inA((tx) => revokeAssignment(tx, a.tenantId, ofA, revocation))).toBe(true);
        expect(await idsOf('role_members', a, `status = 'REVOKED'`)).toEqual([ofA]);
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#effectiveAdminAssignments',
      rls: async ({ b, inA }) => {
        const query = { roleIds: [await roleIdOf(b, 'ORG_ADMIN')], now: NOW, limit: 10 };
        expect(await inA((tx) => effectiveAdminAssignments(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, b, inA }) => {
        const ofB = { roleIds: [await roleIdOf(b, 'ORG_ADMIN')], now: NOW, limit: 10 };
        expect(await inA((tx) => effectiveAdminAssignments(tx, a.tenantId, ofB))).toEqual([]);
        const ofA = { roleIds: [await roleIdOf(a, 'ORG_ADMIN')], now: NOW, limit: 10 };
        expect(await inA((tx) => effectiveAdminAssignments(tx, a.tenantId, ofA))).toEqual([
          { id: await assignmentIdOf(a, 'ORG_ADMIN', ADMIN), accountId: ADMIN },
        ]);
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#listAssignments',
      rls: async ({ b, inA }) => {
        const query = { includeRevoked: true, after: null, limit: 100 };
        expect(await inA((tx) => listAssignments(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, b, inA }) => {
        const all = { includeRevoked: true, after: null, limit: 100 };
        const listed = await inA((tx) => listAssignments(tx, a.tenantId, all));
        expect(listed.map((m) => m.id)).toEqual(await roleAssignmentIds(a));
        const ofB = { ...all, roleId: await roleIdOf(b, 'ORG_ADMIN') };
        expect(await inA((tx) => listAssignments(tx, a.tenantId, ofB))).toEqual([]);
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#listTenantUsers',
      rls: async ({ b, inA }) => {
        const query = { after: null, limit: 100 };
        expect(await inA((tx) => listTenantUsers(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, inA }) => {
        const users = await inA((tx) =>
          listTenantUsers(tx, a.tenantId, { after: null, limit: 100 }),
        );
        expect(new Map(users.map((u) => [u.accountId, u.displayName]))).toEqual(
          new Map([
            [ADMIN, 'Admin (A)'],
            [SHARED, 'Shared (A)'],
            [OTHER, 'Other (A)'],
            [a.onlyHere, 'Only (A)'],
          ]),
        );
      },
    },
    {
      fn: 'iam/infra/role-assignment-repository#searchTenantUsers',
      rls: async ({ b, inA }) => {
        const query = { text: '557058:', limit: 100 };
        expect(await inA((tx) => searchTenantUsers(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, inA }) => {
        const search = (text: string) =>
          inA((tx) => searchTenantUsers(tx, a.tenantId, { text, limit: 100 }));
        expect((await search('557058:only')).map((u) => u.accountId)).toEqual([a.onlyHere]);
        expect(await search('(B)')).toEqual([]);
        expect((await search('(A)')).length).toBe(4);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#readRoleMappingByKey',
      rls: async ({ b, inA }) => {
        for (const key of [FINANCE, 'only-b']) {
          expect(await inA((tx) => readRoleMappingByKey(tx, b.tenantId, key))).toBeNull();
        }
      },
      app: async ({ a, inA }) => {
        expect(await inA((tx) => readRoleMappingByKey(tx, a.tenantId, 'only-b'))).toBeNull();
        expect(await inA((tx) => readRoleMappingByKey(tx, a.tenantId, FINANCE))).toMatchObject({
          id: a.mappingId,
          name: 'Finance approvers (A)',
        });
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#readRoleMappings',
      rls: async ({ b, inA }) => {
        const query = { includeArchived: true };
        expect(await inA((tx) => readRoleMappings(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, inA }) => {
        const mappings = await inA((tx) =>
          readRoleMappings(tx, a.tenantId, { includeArchived: true }),
        );
        expect(sorted(mappings.map((m) => m.id))).toEqual(await idsOf('role_mappings', a));
        expect(sorted(mappings.map((m) => m.key))).toEqual([FINANCE, 'only-a']);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#insertRoleMapping',
      rls: async ({ b, inA }) => {
        const row = newMapping('only-a');
        await expect(inA((tx) => insertRoleMapping(tx, b.tenantId, row))).rejects.toMatchObject(
          RLS_REFUSAL,
        );
      },
      app: async ({ a, inA }) => {
        // Keys are the tenant's own: B's key is free in A, A's own key is taken.
        const row = newMapping('only-b');
        expect(await inA((tx) => insertRoleMapping(tx, a.tenantId, row))).toBe(true);
        expect(await idsOf('role_mappings', a, `key = 'only-b'`)).toEqual([row.id]);
        const taken = newMapping(FINANCE);
        expect(await inA((tx) => insertRoleMapping(tx, a.tenantId, taken))).toBe(false);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#writeRoleMapping',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => writeRoleMapping(tx, b.tenantId, b.mappingId, archiving))).toBe(
          false,
        );
      },
      app: async ({ a, b, inA }) => {
        expect(await inA((tx) => writeRoleMapping(tx, a.tenantId, b.mappingId, archiving))).toBe(
          false,
        );
        expect(await inA((tx) => writeRoleMapping(tx, a.tenantId, a.mappingId, archiving))).toBe(
          true,
        );
        expect(await idsOf('role_mappings', a, `status = 'ARCHIVED'`)).toEqual([a.mappingId]);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#countEffectiveMappingMembers',
      rls: async ({ b, inA }) => {
        expect(await inA((tx) => countEffectiveMappingMembers(tx, b.tenantId, NOW))).toEqual(
          new Map(),
        );
      },
      app: async ({ a, inA }) => {
        const counted = await inA((tx) => countEffectiveMappingMembers(tx, a.tenantId, NOW));
        const stored = await sql<{ role_mapping_id: string; n: number }>(
          `SELECT role_mapping_id, count(*)::int AS n FROM public.role_members
            WHERE tenant_id = $1 AND role_mapping_id IS NOT NULL GROUP BY role_mapping_id`,
          [a.tenantId],
        );
        expect(counted).toEqual(new Map(stored.map((r) => [r.role_mapping_id, r.n])));
        expect(counted.get(a.mappingId)).toBe(2);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#readMappingMember',
      rls: async ({ b, inA }) => {
        const id = await mappingMemberIdOf(b, SHARED);
        expect(await inA((tx) => readMappingMember(tx, b.tenantId, id))).toBeNull();
      },
      app: async ({ a, b, inA }) => {
        const ofB = await mappingMemberIdOf(b, SHARED);
        expect(await inA((tx) => readMappingMember(tx, a.tenantId, ofB))).toBeNull();
        const ofA = await mappingMemberIdOf(a, SHARED);
        expect(await inA((tx) => readMappingMember(tx, a.tenantId, ofA))).toMatchObject({
          mappingId: a.mappingId,
          mappingKey: FINANCE,
          principalId: SHARED,
          displayName: 'Shared (A)',
        });
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#findActiveMappingMember',
      rls: async ({ b, inA }) => {
        const target = financeGroup(b.mappingId);
        expect(await inA((tx) => findActiveMappingMember(tx, b.tenantId, target))).toBeNull();
      },
      app: async ({ a, b, inA }) => {
        const ofB = financeGroup(b.mappingId);
        expect(await inA((tx) => findActiveMappingMember(tx, a.tenantId, ofB))).toBeNull();
        const ofA = financeGroup(a.mappingId);
        expect((await inA((tx) => findActiveMappingMember(tx, a.tenantId, ofA)))?.id).toBe(
          await mappingMemberIdOf(a, G_FINANCE),
        );
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#insertMappingMember',
      rls: async ({ b, inA }) => {
        const row = newMappingMember(b.mappingId);
        await expect(inA((tx) => insertMappingMember(tx, b.tenantId, row))).rejects.toMatchObject(
          RLS_REFUSAL,
        );
      },
      app: async ({ a, b, inA }) => {
        const ofB = newMappingMember(b.mappingId);
        await expect(inA((tx) => insertMappingMember(tx, a.tenantId, ofB))).rejects.toMatchObject({
          code: '23503',
          constraint: 'role_members_mapping_fk',
        });
        const row = newMappingMember(a.mappingId);
        expect(await inA((tx) => insertMappingMember(tx, a.tenantId, row))).toBe(true);
        expect(await idsOf('role_members', a, `principal_id = ${lit(OTHER)}`)).toEqual([row.id]);
      },
    },
    {
      fn: 'iam/infra/role-mapping-repository#listMappingMembers',
      rls: async ({ b, inA }) => {
        const query = { mappingId: b.mappingId, includeRevoked: true, limit: 100 };
        expect(await inA((tx) => listMappingMembers(tx, b.tenantId, query))).toEqual([]);
      },
      app: async ({ a, b, inA }) => {
        const ofB = { mappingId: b.mappingId, includeRevoked: true, limit: 100 };
        expect(await inA((tx) => listMappingMembers(tx, a.tenantId, ofB))).toEqual([]);
        const ofA = { ...ofB, mappingId: a.mappingId };
        const listed = await inA((tx) => listMappingMembers(tx, a.tenantId, ofA));
        expect(listed.map((m) => m.id)).toEqual(
          await idsOf('role_members', a, `role_mapping_id = ${lit(a.mappingId)}`),
        );
        expect(listed.map((m) => m.displayName)).toEqual(['Finance (A)', 'Shared (A)']);
      },
    },
  ];
}
const REPOSITORY_CASES = repositoryCases();

/**
 * Infra exports that touch no table. The S15 gateway adapters take their tenant and site from the
 * caller's context; the service cases below run them against a per-site scripted gateway. The
 * policy change listener only evicts the cache entry of the tenant a notification names, so a
 * forged notification costs a reload, never a row.
 */
const NOT_REPOSITORIES: Readonly<Record<string, string>> = {
  'iam/infra/gateway-directory#directoryCall': "the directory's gateway call for a request",
  'iam/infra/gateway-directory#expansionCall': "a group listing's gateway call for a request",
  'iam/infra/gateway-directory#GatewayDirectorySource': 'directory lookups through the gateway',
  'iam/infra/gateway-directory#GatewayGroupMemberSource': 'group expansion through the gateway',
  'iam/infra/gateway-directory#GatewayPrincipalSearch': 'principal search through the gateway',
  'iam/infra/policy-cache#PolicyChangeListener': 'a LISTEN session that evicts cache entries',
  'iam/infra/policy-cache#reconnectDelayMs': "the listener's reconnect backoff",
  'iam/infra/policy-repository#policyChangedTenant': 'parses a policy change notification',
  'tenancy/infra/site-admin-check#GatewaySiteAdminCheck':
    "the bootstrap claim's site administrator check through the gateway",
};

const S03_MODULES = ['tenancy', 'iam'] as const;

describe('INV-01 S03-AC-005: S03 repository methods under tenant A', () => {
  it('cover every exported function of the tenancy and iam infra modules', async () => {
    const exported: string[] = [];
    for (const module of S03_MODULES) {
      const dir = fileURLToPath(new URL(`../../src/modules/${module}/infra/`, import.meta.url));
      const files = (await readdir(dir)).filter(
        (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
      );
      for (const file of files) {
        const loaded = (await import(pathToFileURL(`${dir}${file}`).href)) as Record<
          string,
          unknown
        >;
        for (const [name, value] of Object.entries(loaded)) {
          if (typeof value === 'function') {
            exported.push(`${module}/infra/${file.slice(0, -'.ts'.length)}#${name}`);
          }
        }
      }
    }
    expect(sorted(exported)).toEqual(
      sorted([...REPOSITORY_CASES.map((c) => c.fn), ...Object.keys(NOT_REPOSITORIES)]),
    );
  });

  describe.each(['RLS', 'APP'] as const)('%s', (layer) => {
    it.each(REPOSITORY_CASES.map((c) => [c.fn, c] as const))(
      '%s reads and writes no row of tenant B',
      async (_fn, kase) => {
        const probe: Probe = { a, b, inA: (fn) => inTenant(a, fn) };
        await kase.arrange?.(probe);
        if (layer === 'APP') await setRls(false);
        // Without RLS, pos_app bound to A sees both tenants: only the statements filter then.
        expect(
          await asApp(a, 'SELECT count(DISTINCT tenant_id)::int AS n FROM public.role_members'),
        ).toEqual([{ n: layer === 'APP' ? 2 : 1 }]);
        const before = await rowsOf(b);
        await (layer === 'RLS' ? kase.rls : kase.app)(probe);
        expect(await rowsOf(b)).toEqual(before);
      },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// S03-AC-005: raw SQL under the app role

describe('INV-01 S03-AC-005: raw SQL as pos_app bound to tenant A', () => {
  it('covers every table of the tenancy and iam migrations', async () => {
    const dir = fileURLToPath(new URL('../../migrations/', import.meta.url));
    const created: string[] = [];
    for (const file of (await readdir(dir)).filter((f) =>
      /^\d{4}_(tenancy|iam)_.+\.sql$/.test(f),
    )) {
      const text = await readFile(`${dir}${file}`, 'utf8');
      for (const match of text.matchAll(/CREATE TABLE IF NOT EXISTS (public\.[a-z_]+)/g)) {
        if (match[1] !== undefined) created.push(match[1]);
      }
    }
    expect(sorted(S03_TABLES.map((t) => t.table))).toEqual(sorted(created));
  });

  it.each(S03_TABLES.map((spec) => [spec.table, spec] as const))(
    '%s: A sees its own rows only and writes none of B',
    async (_table, spec) => {
      const { table, tenantColumn: column } = spec;
      const [own] = await sql<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`,
        [a.tenantId],
      );
      expect(own?.n).toBeGreaterThan(0);
      // The shared key really selects a row of each tenant.
      expect(
        await sql(`SELECT DISTINCT ${column} AS tenant FROM ${table} WHERE ${spec.sameKey}`),
      ).toHaveLength(2);
      const before = { a: await rowsOf(a), b: await rowsOf(b) };

      expect(
        await asApp(
          a,
          `SELECT count(*)::int AS n,
                  count(*) FILTER (WHERE ${column} <> ${lit(a.tenantId)})::int AS other
             FROM ${table}`,
        ),
      ).toEqual([{ n: own?.n, other: 0 }]);
      expect(
        await asApp(
          a,
          `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = ${lit(b.tenantId)}`,
        ),
      ).toEqual([{ n: 0 }]);
      expect(
        await asApp(a, `SELECT DISTINCT ${column} AS tenant FROM ${table} WHERE ${spec.sameKey}`),
      ).toEqual([{ tenant: a.tenantId }]);
      expect(await asApp(null, `SELECT count(*)::int AS n FROM ${table}`)).toEqual([{ n: 0 }]);

      const row = spec.row(b);
      const insert = `INSERT INTO ${table} (${Object.keys(row).join(', ')})
        VALUES (${Object.values(row).map(lit).join(', ')}) RETURNING 1`;
      expect(await attempt(asApp(a, insert))).toBe('42501');
      for (const write of [
        `UPDATE ${table} SET ${spec.touch} = ${spec.touch} WHERE ${column} = ${lit(b.tenantId)}`,
        `UPDATE ${table} SET ${column} = ${lit(b.tenantId)} WHERE ${column} = ${lit(a.tenantId)}`,
        `DELETE FROM ${table} WHERE ${column} = ${lit(b.tenantId)}`,
      ]) {
        expect([0, '42501']).toContain(await attempt(asApp(a, `${write} RETURNING 1`)));
      }
      expect({ a: await rowsOf(a), b: await rowsOf(b) }).toEqual(before);
    },
  );
});

describe('INV-01 S03-DR-012: references between S03 tables', () => {
  type ForeignKey = {
    name: string;
    source: string;
    target: string;
    cols: string[];
    refs: string[];
  };
  const tenantColumnOf = (table: string) =>
    S03_TABLES.find((t) => t.table === table)?.tenantColumn ?? 'none';

  it('carry the tenant in every foreign key between two S03 tables', async () => {
    const keys = await sql<ForeignKey>(
      `SELECT c.conname AS name,
              sn.nspname || '.' || s.relname AS source,
              tn.nspname || '.' || t.relname AS target,
              ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n
                     ORDER BY k.i) AS cols,
              ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, i)
                      JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n
                     ORDER BY k.i) AS refs
         FROM pg_constraint c
         JOIN pg_class s ON s.oid = c.conrelid JOIN pg_namespace sn ON sn.oid = s.relnamespace
         JOIN pg_class t ON t.oid = c.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
        WHERE c.contype = 'f' ORDER BY 1`,
    );
    const between = keys.filter(
      (k) => tenantColumnOf(k.source) !== 'none' && tenantColumnOf(k.target) !== 'none',
    );
    expect(between.map((k) => k.name)).toEqual(
      expect.arrayContaining([
        'role_members_role_fk',
        'role_members_mapping_fk',
        'tenants_policy_version_fk',
      ]),
    );
    // The only keys that name another tenant on purpose: a sample tenant's live owner, and the live
    // tenant's pointer to its sample (migration 0032). Both point from a live/sample pair inward.
    const crossTenant: Readonly<Record<string, string>> = {
      tenants_sample_of_fk: 'sample_of_tenant_id->id',
      sample_workspaces_sample_fk: 'sample_tenant_id->id',
    };
    for (const [name, pair] of Object.entries(crossTenant)) {
      const key = between.find((k) => k.name === name);
      expect(key?.cols.map((col, i) => `${col}->${key.refs[i] ?? ''}`)).toEqual([pair]);
    }
    for (const key of between.filter((k) => !(k.name in crossTenant))) {
      const pairs = key.cols.map((col, i) => `${col}->${key.refs[i] ?? ''}`);
      expect({ key: key.name, pairs }).toEqual({
        key: key.name,
        pairs: expect.arrayContaining([
          `${tenantColumnOf(key.source)}->${tenantColumnOf(key.target)}`,
        ]) as unknown,
      });
    }
  });

  it("refuse a row of A that names B's role, mapping or policy version, even as superuser", async () => {
    const [role] = await sql<{ id: string }>(
      `SELECT id FROM public.roles WHERE tenant_id = $1 AND key = 'ORG_ADMIN'`,
      [b.tenantId],
    );
    const member = (target: 'role_id' | 'role_mapping_id', id: string | undefined) =>
      sql(
        `INSERT INTO public.role_members (id, tenant_id, ${target}, principal_type, principal_id,
           granted_by, granted_at)
         VALUES ($1, $2, $3, 'USER', $4, $5, now())`,
        [ids.next('rmb'), a.tenantId, id, SHARED, BY_ADMIN],
      );
    await expect(member('role_id', role?.id)).rejects.toMatchObject({
      code: '23503',
      constraint: 'role_members_role_fk',
    });
    await expect(member('role_mapping_id', b.mappingId)).rejects.toMatchObject({
      code: '23503',
      constraint: 'role_members_mapping_fk',
    });
    await expect(
      sql(
        `UPDATE public.tenants SET current_policy_version_id = $2, current_policy_version_no = 2
          WHERE id = $1`,
        [a.tenantId, b.policyVersionId],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'tenants_policy_version_fk' });
  });
});

// ---------------------------------------------------------------------------------------------
// Services and queries over a scripted gateway with one Atlassian site per tenant

type SiteDirectory = {
  /** Active Atlassian accounts and their display names. */
  readonly accounts: Map<string, string>;
  readonly groupsOf: Map<string, string[]>;
  readonly membersOf: Map<string, string[]>;
  /** Groups the group picker finds, by ID. */
  readonly groupNames: Map<string, string>;
  /** Accounts `/mypermissions` says administer the site. */
  readonly admins: Set<string>;
};

type GatewayCallSeen = {
  readonly tenantId: string;
  readonly cloudId: string;
  readonly path: string;
};

let sites: Map<string, SiteDirectory>;
let calls: GatewayCallSeen[];

function reply(status: number, body?: unknown) {
  const bytes = body === undefined ? null : new TextEncoder().encode(JSON.stringify(body));
  const response: TransportResponse = {
    status,
    headers: { get: () => null },
    body:
      bytes === null
        ? null
        : new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
  };
  return Promise.resolve(response);
}

/** Jira's user, user-groups and group-member endpoints of the site the call's context names. */
const scriptedTransport: AtlassianTransport = {
  kind: 'FORGE_REMOTE',
  send(request, { ctx }) {
    calls.push({ tenantId: ctx.tenantId, cloudId: ctx.cloudId, path: request.path });
    const site = sites.get(ctx.cloudId);
    const query = request.query ?? {};
    if (site === undefined) return reply(404);
    if (request.path === '/rest/api/3/user') {
      const accountId = query['accountId'] ?? '';
      const displayName = site.accounts.get(accountId);
      return displayName === undefined
        ? reply(404)
        : reply(200, { accountId, accountType: 'atlassian', active: true, displayName });
    }
    if (request.path === '/rest/api/3/user/groups') {
      const groups = site.groupsOf.get(query['accountId'] ?? '') ?? [];
      return reply(
        200,
        groups.map((groupId) => ({ name: groupId, groupId })),
      );
    }
    if (request.path === '/rest/api/3/group/member') {
      const members = site.membersOf.get(query['groupId'] ?? '');
      if (members === undefined) return reply(404);
      const startAt = Number(query['startAt']);
      const end = Math.min(members.length, startAt + Number(query['maxResults']));
      return reply(200, {
        startAt,
        isLast: end >= members.length,
        values: members.slice(startAt, end).map((accountId) => ({
          accountId,
          accountType: 'atlassian',
          active: true,
          displayName: site.accounts.get(accountId) ?? accountId,
        })),
      });
    }
    if (request.path === '/rest/api/3/groups/picker') {
      const text = (query['query'] ?? '').toLowerCase();
      return reply(200, {
        groups: [...site.groupNames]
          .filter(([, name]) => name.toLowerCase().includes(text))
          .map(([groupId, name]) => ({ groupId, name })),
      });
    }
    if (request.path === '/rest/api/3/mypermissions') {
      const caller = ctx.principal.type === 'USER' ? ctx.principal.accountId : '';
      return reply(200, {
        permissions: {
          ADMINISTER: { havePermission: site.admins.has(caller) },
          SYSTEM_ADMIN: { havePermission: false },
        },
      });
    }
    return reply(404);
  },
};

const jiraClients = () => {
  const core = createGatewayCore({ transport: scriptedTransport, clock });
  return (call: GatewayCall): JiraClient => createJiraClient({ core, clock }, call);
};

/** The gateway calls made, by the tenant that made them and the site they reached. */
const callsBySite = () =>
  sorted(
    calls.map(
      (c) =>
        `${c.tenantId === a.tenantId ? 'A' : c.tenantId === b.tenantId ? 'B' : '?'}->${c.cloudId}`,
    ),
  );

const executionFacts = (participantAccountIds: readonly string[]): ExecutionFacts => ({
  runId: 'run_1',
  procedureId: 'prc_1',
  versionId: 'prv_1',
  requesterAccountId: OTHER,
  initiatorAccountId: OTHER,
  ownerAccountIds: [],
  participantAccountIds,
  procedureOwnerAccountIds: [],
  policies: {},
});

/**
 * The approval both tenants hold under the same ID: on site A the shared account takes part, on
 * site B it does not.
 */
const approvalFacts = (t: Tenant): AuthzFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'financeApproval',
  approvalRoleBinding: `role-mapping:${FINANCE}`,
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [],
  approversOfRelatedNodes: {},
  execution: executionFacts(t.site === 'A' ? [SHARED] : []),
  loadedAt: NOW,
  loadedBy: 'execution',
});

const outcome = (d: AuthzDecision) => [d.allowed, d.code ?? null, d.reasons];

describe('INV-01: S03 services and queries under tenant A', () => {
  beforeEach(() => {
    calls = [];
    sites = new Map([
      [
        a.cloudId,
        {
          accounts: new Map([
            [SHARED, 'Shared at site A'],
            [b.onlyHere, 'Newcomer at site A'],
            ['557058:member-a', 'Member at site A'],
          ]),
          groupsOf: new Map([[SHARED, ['grp-a-refreshed']]]),
          membersOf: new Map([[G_FINANCE, [SHARED, '557058:member-a']]]),
          groupNames: new Map([[G_FINANCE, 'Finance at site A']]),
          admins: new Set(),
        },
      ],
      [
        b.cloudId,
        {
          accounts: new Map([
            [SHARED, 'Shared at site B'],
            ['557058:member-b', 'Member at site B'],
          ]),
          groupsOf: new Map([[SHARED, ['grp-b-refreshed']]]),
          membersOf: new Map([[G_FINANCE, [SHARED, '557058:member-b']]]),
          groupNames: new Map([[G_FINANCE, 'Finance at site B']]),
          admins: new Set([SHARED]),
        },
      ],
    ]);
  });

  it('authorize: the same account holds independent grants in each tenant', async () => {
    const { authz } = composeAuthorization({ db: tdb.db, clock, jira: jiraClients() });
    const administer = (t: Tenant, principal = user(SHARED), tenant = t) =>
      authz.authorize(ctxOf(t, principal), 'tenant.admin', { kind: 'TENANT', id: tenant.tenantId });
    const approve = (t: Tenant) => {
      const ctx = ctxOf(t);
      return tdb.db.withTenantTx(ctx, {}, (tx) =>
        authz.authorize(ctx, 'approval.decide', APPROVAL, approvalFacts(t), {
          tx,
          controlled: true,
        }),
      );
    };
    const before = await rowsOf(b);

    // A's policy and directory: approver through grp-finance, no administrator.
    const adminInA = await administer(a);
    expect(outcome(adminInA)).toEqual([false, 'FORBIDDEN', ['NO_GRANT']]);
    expect(adminInA.policyVersionId).toBe(a.policyVersionId);
    expect(outcome(await approve(a))).toEqual([true, null, ['GRANT_VIA_GROUP']]);
    // A's administrator gets nothing on tenant B's tenant.
    expect(outcome(await administer(a, user(ADMIN)))).toEqual([true, null, ['GRANT_VIA_ROLE']]);
    expect(outcome(await administer(a, user(ADMIN), b))).toEqual([
      false,
      'FORBIDDEN',
      ['NO_GRANT'],
    ]);
    expect(await rowsOf(b)).toEqual(before);

    // B, right after, from its own policy (not A's cached one) and its own directory row.
    const adminInB = await administer(b);
    expect(outcome(adminInB)).toEqual([true, null, ['GRANT_VIA_GROUP']]);
    expect(adminInB.policyVersionId).toBe(b.policyVersionId);
    expect((await approve(b)).allowed).toBe(false);
    // Fresh caches on both sides: nothing asked Atlassian.
    expect(calls).toEqual([]);
  });

  it('getMyCapabilities: A’s policy, A’s facts loaders and A’s tenant only', async () => {
    const loaded: string[] = [];
    const loader: AuthzFactsLoader = {
      module: 'execution',
      kinds: ['APPROVAL'],
      load: (_tx, ctx, refs) => {
        loaded.push(ctx.tenantId);
        const t = ctx.tenantId === a.tenantId ? a : ctx.tenantId === b.tenantId ? b : undefined;
        const found = refs.flatMap((ref): [string, AuthzFacts][] =>
          t !== undefined && ref.id === APPROVAL.id ? [[ref.id, approvalFacts(t)]] : [],
        );
        return Promise.resolve(new Map(found));
      },
    };
    const { capabilities } = composeAuthorization({
      db: tdb.db,
      clock,
      jira: jiraClients(),
      factsLoaders: [loader],
    });
    const refs: ResourceRef[] = [APPROVAL, { kind: 'TENANT', id: b.tenantId }];

    const inA = await capabilities.getMyCapabilities(ctxOf(a), refs, { includeTenant: true });
    expect(inA).toMatchObject({
      policyVersionId: a.policyVersionId,
      principal: `user:${SHARED}`,
      resources: [
        {
          ref: APPROVAL,
          actions: {
            'execution.read': { state: 'ALLOWED' },
            'approval.decide': { state: 'ALLOWED' },
          },
        },
      ],
      omittedCount: 1,
    });
    expect([inA.tenant['tenant.admin'], inA.tenant['roles.manage']]).toEqual(['DENIED', 'DENIED']);
    expect(JSON.stringify(inA)).not.toContain(b.tenantId);

    // The same refs under B: B's own tenant is visible to its administrator, the approval is not.
    const inB = await capabilities.getMyCapabilities(ctxOf(b), refs, { includeTenant: true });
    expect(inB).toMatchObject({
      policyVersionId: b.policyVersionId,
      resources: [
        {
          ref: { kind: 'TENANT', id: b.tenantId },
          actions: { 'tenant.admin': { state: 'ALLOWED' } },
        },
      ],
      omittedCount: 1,
    });
    expect([inB.tenant['tenant.admin'], inB.tenant['roles.manage']]).toEqual([
      'ALLOWED',
      'ALLOWED',
    ]);
    expect(loaded).toEqual([a.tenantId, b.tenantId]);
  });

  it('resolveRoleMapping and previewRoleMapping name A’s members, through A’s site', async () => {
    const { roleMappings } = composeAuthorization({ db: tdb.db, clock, jira: jiraClients() });
    const before = await rowsOf(b);

    expect(await roleMappings.resolveRoleMapping(ctxOf(a), FINANCE, NOW)).toEqual({
      mappingKey: FINANCE,
      mappingId: a.mappingId,
      status: 'RESOLVED',
      policyVersionId: a.policyVersionId,
      resolvedAt: NOW,
      requiredPermissions: ['approval.decide'],
      users: [{ accountId: SHARED, via: 'DIRECT', memberDecisionGrant: false, active: true }],
      groups: [
        { groupId: G_FINANCE, memberDecisionGrant: true, expanded: false, truncated: false },
      ],
    });
    expect(await roleMappings.resolveRoleMapping(ctxOf(a), 'only-b', NOW)).toMatchObject({
      status: 'UNMAPPED',
    });

    const preview = await roleMappings.previewRoleMapping(ctxOf(a, user(ADMIN)), FINANCE, NOW, {
      expandGroups: true,
    });
    expect(preview).toMatchObject({
      mappingId: a.mappingId,
      policyVersionId: a.policyVersionId,
      status: 'RESOLVED',
      users: [
        { accountId: SHARED, via: 'DIRECT', displayName: 'Shared (A)' },
        { accountId: '557058:member-a', via: 'GROUP', displayName: 'Member at site A' },
      ],
      groups: [{ groupId: G_FINANCE, expanded: true, displayName: 'Finance (A)' }],
    });
    const text = JSON.stringify(preview);
    for (const leak of ['(B)', 'site B', '557058:member-b', b.mappingId, b.policyVersionId]) {
      expect(text).not.toContain(leak);
    }
    expect(callsBySite()).toEqual(['A->cloud-a']);
    expect(await rowsOf(b)).toEqual(before);

    // The same key in B answers B's mapping.
    const previewB = await roleMappings.previewRoleMapping(ctxOf(b, user(ADMIN)), FINANCE, NOW, {
      expandGroups: true,
    });
    expect(previewB).toMatchObject({
      mappingId: b.mappingId,
      groups: [{ groupId: G_FINANCE, displayName: 'Finance (B)' }],
    });
    expect(previewB.users.map((u) => u.accountId)).toEqual([SHARED, '557058:member-b']);
  });

  it('directory lookup, JIT admission and group refresh stay in the bound tenant', async () => {
    const directory = new IdentityDirectory({
      clock,
      sync: { source: new GatewayDirectorySource({ jira: jiraClients(), clock }), db: tdb.db },
    });
    const lookup = (t: Tenant, accountId: string) =>
      tdb.db.withReadTx(ctxOf(t), (tx) => directory.lookup(tx, ctxOf(t), accountId));
    const groupsIn = async (t: Tenant) => [...((await lookup(t, SHARED))?.groups?.groupIds ?? [])];
    const before = await rowsOf(b);

    expect(await groupsIn(a)).toEqual([G_FINANCE]);
    expect(await groupsIn(b)).toEqual([G_ADMINS]);

    // B's account joins site A: A admits it from site A's answer; B's row stays as it was.
    expect((await lookup(a, b.onlyHere))?.standing).toEqual({
      status: 'ACTIVE',
      accountType: 'atlassian',
    });
    expect(
      await sql('SELECT tenant_id FROM public.tenant_users WHERE account_id = $1', [b.onlyHere]),
    ).toHaveLength(2);
    expect(await rowsOf(b)).toEqual(before);
    expect(callsBySite()).toEqual(['A->cloud-a']);

    // Both caches go stale; the same account refreshes in both tenants at once.
    calls = [];
    await sql('UPDATE public.tenant_users SET group_memberships = $2 WHERE account_id = $1', [
      SHARED,
      memberships([], '2026-12-11T07:00:00.000Z'),
    ]);
    const [refreshedA, refreshedB] = await Promise.all([
      directory.groupsFor(ctxOf(a), SHARED, null, true),
      directory.groupsFor(ctxOf(b), SHARED, null, true),
    ]);
    expect([...refreshedA.view.groupIds]).toEqual(['grp-a-refreshed']);
    expect([...refreshedB.view.groupIds]).toEqual(['grp-b-refreshed']);
    expect((await storedUser(a, SHARED))?.group_memberships).toMatchObject({
      groupIds: ['grp-a-refreshed'],
    });
    expect((await storedUser(b, SHARED))?.group_memberships).toMatchObject({
      groupIds: ['grp-b-refreshed'],
    });
    expect(callsBySite()).toEqual(['A->cloud-a', 'B->cloud-b']);
  });

  it('principal search and the site administrator check ask the bound tenant’s site', async () => {
    const search = new GatewayPrincipalSearch({ jira: jiraClients(), clock });
    const siteAdmins = new GatewaySiteAdminCheck({ jira: jiraClients(), clock });

    expect(await search.findGroups(ctxOf(a), 'finance', 10)).toEqual([
      { groupId: G_FINANCE, displayName: 'Finance at site A' },
    ]);
    expect(await search.findUser(ctxOf(a), b.onlyHere)).toMatchObject({
      displayName: 'Newcomer at site A',
    });
    expect(await search.findUser(ctxOf(a), '557058:member-b')).toBeNull();
    // The shared account administers site B only.
    expect(await siteAdmins.isSiteOrProductAdmin(ctxOf(a))).toBe(false);
    expect(callsBySite()).toEqual(Array<string>(4).fill('A->cloud-a'));
    expect(await siteAdmins.isSiteOrProductAdmin(ctxOf(b))).toBe(true);
  });

  describe('continuations through the audit reader', () => {
    const CURSOR_KEY: CursorKey = { kid: 'k1', key: new Uint8Array(32).fill(5) };
    const COMMANDS = new CommandRegistry()
      .register(
        defineCommand({
          name: 'approveMigration',
          payload: z.object({}).strict(),
          result: z.object({}),
          permission: 'migration.approve',
          resource: () => Promise.resolve(null),
          handler: () => Promise.reject(new Error('handlers do not run in this suite')),
        }),
      )
      .seal();
    const plan = (): { ref: ResourceRef; facts: AuthzFacts } => ({
      ref: { kind: 'MIGRATION_PLAN', id: 'mpl_1' },
      facts: {
        kind: 'MIGRATION_PLAN',
        planId: 'mpl_1',
        plannedByAccountId: OTHER,
        secondReviewRequired: true,
        execution: executionFacts([]),
        loadedAt: NOW,
        loadedBy: 'test',
      },
    });

    it("a job in one tenant cannot continue the other tenant's decision", async () => {
      const reader = new KernelAuditReader({
        cursors: new CursorCodec(new Secret<readonly CursorKey[]>([CURSOR_KEY]), clock),
      });
      const writer = new KernelAuditWriter({
        clock,
        ids,
        payloads: new AuditPayloadRegistry(),
        strictPayloads: true,
      });
      const { authz } = composeAuthorization({
        db: tdb.db,
        clock,
        continuations: { audit: reader, commands: COMMANDS },
      });
      const target = plan();
      // Both administrators approve under the same correlation ID: identical keys in both audits.
      const correlationId = ids.next('cor');
      const approve = (t: Tenant) => {
        const ctx = ctxOf(t, user(ADMIN), correlationId);
        return tdb.db.withTenantTx(ctx, {}, async (tx) => {
          const decision = await authz.authorize(
            ctx,
            'migration.approve',
            target.ref,
            target.facts,
            {
              tx,
              controlled: true,
            },
          );
          expect(decision.allowed).toBe(true);
          return writer.appendCommand(tx, {
            action: 'approveMigration',
            commandId: ids.next('cor').slice(4),
            controlled: true,
            authz: {
              evaluatedPrincipal: decision.evaluatedPrincipal,
              policyVersionId: decision.policyVersionId,
              reasons: decision.reasons,
            },
          });
        });
      };
      const fromA: ContinuationRef = {
        command: 'applyMigration',
        auditEventId: await approve(a),
        correlationId,
      };
      const fromB: ContinuationRef = { ...fromA, auditEventId: await approve(b) };
      const runJob = (t: Tenant, ref: ContinuationRef) => {
        const ctx = trustedContext({
          tenantId: t.tenantId,
          cloudId: t.cloudId,
          installationId: t.installationId,
          principal: { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf: ADMIN },
          surface: 'WORKER',
          tokens: { user: false, app: true },
          correlationId,
          continuationOf: ref,
        });
        return tdb.db.withTenantTx(ctx, {}, (tx) =>
          authz.authorize(ctx, 'migration.approve', target.ref, target.facts, {
            tx,
            controlled: true,
          }),
        );
      };
      const invalid = [false, 'FORBIDDEN', ['CONTINUATION_INVALID']];

      expect(outcome(await runJob(a, fromA))).toEqual([true, null, []]);
      expect(outcome(await runJob(a, fromB))).toEqual(invalid);
      expect(outcome(await runJob(b, fromB))).toEqual([true, null, []]);
      expect(outcome(await runJob(b, fromA))).toEqual(invalid);

      const source = new ContinuationSource({ audit: reader, commands: COMMANDS });
      expect(await inTenant(a, (tx) => source.evidence(tx, fromB))).toEqual({
        ref: fromB,
        origin: null,
        originPermission: null,
      });
    });
  });

  // No query explains a decision yet; this case lands with it.
  it.todo('explainAuthorizationDecision (T03-011) answers from the bound tenant’s audit only');
});

// ---------------------------------------------------------------------------------------------
// S03-AC-004 through the HTTP server

describe('INV-01 S03-AC-004: identity fields in a request body', () => {
  let signer: FitSigner;

  beforeAll(async () => {
    signer = await FitSigner.start({ clock: new FixedClock(NOW) });
  });

  afterAll(async () => {
    await signer.stop();
  });

  it('runs queries and commands as tenant A and the FIT account, ignores the fields and counts them', async () => {
    const metrics = new Registry();
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const tenancy = tenancyTelemetry(metrics, quiet, 'development');
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        logLines.push(chunk.toString('utf8'));
        done();
      },
    });
    const invariants: string[] = [];
    const authorization = composeAuthorization({ db: tdb.db, clock });
    const build = { version: '0.0.0-test', buildSha: 'abc1234'.padEnd(40, '0') };
    const queries = composeQueries({
      info: { ...build, environment: 'development' },
      db: tdb.db,
      flags: new FakeFlagReader(),
      flagDefinitions: new FlagRegistry().seal(),
      authz: authorization.authz,
      capabilities: authorization.capabilities,
      roleMappings: authorization.roleMappings,
      audit: { append: () => Promise.reject(new Error('these queries write no audit')) },
      cursorKeys: new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]),
      clock,
      onInvariant: (invariant) => invariants.push(invariant),
      onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
    });
    // The administration commands as `main-api.ts` registers them (T03-013, T03-008).
    const payloads = new AuditPayloadRegistry();
    const registry = new CommandRegistry();
    const locks = new AggregateLockRegistry();
    registerAdministrationCommands(registry, locks, {
      directory: authorization.directory,
      clock,
      payloads,
    }).seal();
    const commands = composeCommands({
      registry,
      tasks: new TaskRegistry().seal(),
      locks,
      db: tdb.db,
      flags: new FakeFlagReader(),
      authz: authorization.authz,
      audit: new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true }),
      clock,
      ids,
      pseudonymSalt: new Secret(new Uint8Array(32).fill(7)),
      hooks: commandTelemetry(registryRecorder(metrics), quiet, (invariant) =>
        invariants.push(invariant),
      ),
      onIdentityFieldsIgnored: tenancy.onIdentityFieldsIgnored,
    });
    const server = buildServer({
      build,
      fitVerifier: createFitVerifier({
        keys: new JwksCache({
          url: signer.jwksUrl,
          clock,
          allowInsecureHttp: true,
          timeoutMs: 500,
        }),
        clock,
        issuer: FIT_TEST.issuer,
        appId: FIT_TEST.appId,
        algorithms: ['RS256'],
        allowedEnvironmentIds: [FIT_TEST.environmentId],
        environmentType: 'development',
        clockSkewSeconds: 60,
        maxLifetimeSeconds: 3_600,
      }),
      contextBuilder: new ContextBuilder({
        surfaces: new SurfaceRegistry(S01_SURFACES),
        tenants: composeTenantResolver({
          db: tdb.db,
          clock,
          posEnv: 'local',
          appId: FIT_TEST.appId,
          environment: 'development',
          dataRegion: 'aws:us-west-2',
          onResolverEvent: () => undefined,
        }),
        clock,
        positiveTtlMs: 0,
        negativeTtlMs: 0,
      }),
      commands: commands.dispatcher,
      queries: queries.dispatcher,
      pseudonymize: accountPseudonymizer(new Secret(new Uint8Array(32).fill(7))),
      lag: { lagMs: () => 0 },
      logger: createLogger({ level: 'warn' }, sink),
      limits: DEFAULT_HTTP_LIMITS,
    });

    const fitOf = (accountId: string) =>
      signer.sign({
        principal: accountId,
        app: { installationId: a.installationId },
        context: { cloudId: a.cloudId },
      });

    /** A query from a site A user, whose body names tenant B and B's administrator. */
    const ask = async (accountId: string, query: string, params: Record<string, unknown>) => {
      const token = await fitOf(accountId);
      const res = await server.inject({
        method: 'POST',
        url: `/v1/query/${query}`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          query,
          schemaVersion: '1',
          tenantId: b.tenantId,
          params: { ...params, accountId: ADMIN },
        },
      });
      expect(res.statusCode).toBe(200);
      return res.json<{ ok: boolean; result: Record<string, unknown> }>().result;
    };

    /** `assignRole` from a site A user, whose body names tenant B and B's administrator. */
    let keys = 0;
    const assign = async (accountId: string, payload: Record<string, unknown>) => {
      keys += 1;
      const res = await server.inject({
        method: 'POST',
        url: '/v1/cmd/assignRole',
        headers: { authorization: `Bearer ${await fitOf(accountId)}` },
        payload: {
          command: 'assignRole',
          schemaVersion: '1',
          commandId: ids.next('cor').slice(4),
          idempotencyKey: `cross-tenant-key-${String(keys)}`,
          tenantId: b.tenantId,
          payload: { ...payload, accountId: ADMIN },
        },
      });
      return {
        status: res.statusCode,
        body: res.json<{
          ok: boolean;
          result?: Record<string, unknown>;
          error?: { code: string };
        }>(),
      };
    };

    /** `updateTenantSettings` from a site A user, whose body names tenant B and B's administrator. */
    const updateSettings = async (accountId: string, expectedOf: Tenant) => {
      keys += 1;
      const res = await server.inject({
        method: 'POST',
        url: '/v1/cmd/updateTenantSettings',
        headers: { authorization: `Bearer ${await fitOf(accountId)}` },
        payload: {
          command: 'updateTenantSettings',
          schemaVersion: '1',
          commandId: ids.next('cor').slice(4),
          idempotencyKey: `cross-tenant-key-${String(keys)}`,
          tenantId: b.tenantId,
          expected: [{ aggregate: 'tenant_settings', id: expectedOf.tenantId, revision: 1 }],
          payload: { patch: { orgName: 'Renamed' }, accountId: ADMIN },
        },
      });
      return {
        status: res.statusCode,
        body: res.json<{
          ok: boolean;
          result?: Record<string, unknown>;
          error?: { code: string };
        }>(),
      };
    };

    /** A role mapping command (T03-017) from a site A user, naming tenant B and B's administrator. */
    const mappingCommand = async (
      accountId: string,
      command: string,
      payload: Record<string, unknown>,
      expected?: readonly { aggregate: string; id: string; revision: number }[],
    ) => {
      keys += 1;
      const res = await server.inject({
        method: 'POST',
        url: `/v1/cmd/${command}`,
        headers: { authorization: `Bearer ${await fitOf(accountId)}` },
        payload: {
          command,
          schemaVersion: '1',
          commandId: ids.next('cor').slice(4),
          idempotencyKey: `cross-tenant-key-${String(keys)}`,
          tenantId: b.tenantId,
          ...(expected === undefined ? {} : { expected }),
          payload: { ...payload, accountId: ADMIN },
        },
      });
      return {
        status: res.statusCode,
        body: res.json<{
          ok: boolean;
          result?: Record<string, unknown>;
          error?: { code: string };
        }>(),
      };
    };

    try {
      await server.ready();
      const before = await rowsOf(b);

      // As tenant B, or as its administrator, both permissions would be allowed.
      const capabilities = await ask(SHARED, 'getMyCapabilities', {
        resources: [],
        includeTenant: true,
      });
      expect(capabilities).toEqual({
        ...(await authorization.capabilities.getMyCapabilities(ctxOf(a), [], {
          includeTenant: true,
        })),
        resources: [],
      });
      expect(capabilities).toMatchObject({
        policyVersionId: a.policyVersionId,
        principal: `user:${SHARED}`,
        tenant: { 'tenant.admin': 'DENIED', 'roles.manage': 'DENIED' },
      });

      const preview = await ask(ADMIN, 'previewRoleMapping', { mappingKey: FINANCE });
      expect(preview).toMatchObject({
        mappingId: a.mappingId,
        policyVersionId: a.policyVersionId,
        groups: [{ groupId: G_FINANCE, displayName: 'Finance (A)' }],
      });

      // The shared account administers site B through its group, and nothing on site A.
      const approver = { roleKey: 'APPROVER', principal: { type: 'USER', id: OTHER } };
      const refused = await assign(SHARED, approver);
      expect([refused.status, refused.body.error?.code]).toEqual([403, 'FORBIDDEN']);

      // A's administrator grants in A: the row, the policy version and the event are A's.
      const granted = await assign(ADMIN, approver);
      expect(granted.status).toBe(200);
      const roleMemberId = String(granted.body.result?.['roleMemberId']);
      expect(
        await sql(
          `SELECT m.tenant_id, r.key, m.principal_id, m.granted_by FROM public.role_members m
             JOIN public.roles r ON r.id = m.role_id WHERE m.id = $1`,
          [roleMemberId],
        ),
      ).toEqual([
        { tenant_id: a.tenantId, key: 'APPROVER', principal_id: OTHER, granted_by: BY_ADMIN },
      ]);
      expect(
        await sql(`SELECT tenant_id FROM public.authorization_policy_versions WHERE id = $1`, [
          granted.body.result?.['policyVersionId'],
        ]),
      ).toEqual([{ tenant_id: a.tenantId }]);
      expect(
        await sql(
          `SELECT tenant_id FROM kernel.outbox_events WHERE event_type = 'RoleAssignmentChanged'`,
        ),
      ).toEqual([{ tenant_id: a.tenantId }]);

      // Settings: A's subset for the shared account (which administers B), A's full document
      // for A's administrator; B's settings can be neither named nor changed from A.
      expect(await ask(SHARED, 'getTenantSettings', {})).toMatchObject({
        view: 'PRESENTATION',
        orgName: 'Site A',
        administrationClaimable: false,
      });
      expect(await ask(ADMIN, 'getTenantSettings', {})).toMatchObject({
        view: 'FULL',
        tenantId: a.tenantId,
        orgName: 'Site A',
        publicationPolicy: { minIndependentApprovals: 1 },
      });
      // Installation details and the ADM-007 overview (T03-024): A's installation only.
      expect(await ask(ADMIN, 'getInstallationDetails', {})).toMatchObject({
        tenantId: a.tenantId,
        cloudId: a.cloudId,
        installations: [{ installationId: a.installationRowId }],
      });
      expect(await ask(ADMIN, 'getAdminHealthOverview', {})).toMatchObject({
        installation: { status: 'OK', products: [{ product: 'JIRA', status: 'ACTIVE' }] },
        backgroundJobs: { status: 'OK' },
      });
      const ofB = await updateSettings(ADMIN, b);
      expect([ofB.status, ofB.body.error?.code]).toEqual([404, 'NOT_FOUND']);
      const ofA = await updateSettings(ADMIN, a);
      expect(ofA.status).toBe(200);
      expect(ofA.body.result).toMatchObject({ settings: { tenantId: a.tenantId }, revision: 2 });
      expect(
        await sql('SELECT tenant_id, org_name FROM public.tenant_settings WHERE tenant_id = $1', [
          a.tenantId,
        ]),
      ).toEqual([{ tenant_id: a.tenantId, org_name: 'Renamed' }]);
      expect(
        await sql(
          `SELECT tenant_id FROM kernel.outbox_events WHERE event_type = 'TenantSettingsChanged'`,
        ),
      ).toEqual([{ tenant_id: a.tenantId }]);

      // Role mappings (T03-017): A's administrator lists, creates and fills A's mappings, under a
      // key only B uses too; B's mapping and members can be neither archived nor removed from A.
      const listed = await ask(ADMIN, 'listRoleMappings', { includeArchived: true });
      expect((listed['items'] as { key: string }[]).map((m) => m.key)).toEqual([FINANCE, 'only-a']);
      const onlyB = { key: 'only-b', name: 'Only B', purpose: 'TASK' };
      const notAdmin = await mappingCommand(SHARED, 'createRoleMapping', onlyB);
      expect([notAdmin.status, notAdmin.body.error?.code]).toEqual([403, 'FORBIDDEN']);
      const created = await mappingCommand(ADMIN, 'createRoleMapping', onlyB);
      expect(created.status).toBe(200);
      expect(
        await sql('SELECT tenant_id, key FROM public.role_mappings WHERE id = $1', [
          created.body.result?.['roleMappingId'],
        ]),
      ).toEqual([{ tenant_id: a.tenantId, key: 'only-b' }]);
      expect(
        await sql(`SELECT tenant_id FROM public.authorization_policy_versions WHERE id = $1`, [
          created.body.result?.['policyVersionId'],
        ]),
      ).toEqual([{ tenant_id: a.tenantId }]);
      const added = await mappingCommand(ADMIN, 'addRoleMappingMember', {
        mappingKey: FINANCE,
        principal: { type: 'USER', id: OTHER },
      });
      expect(added.status).toBe(200);
      expect(
        await sql(
          'SELECT tenant_id, role_mapping_id, principal_id FROM public.role_members WHERE id = $1',
          [added.body.result?.['roleMemberId']],
        ),
      ).toEqual([{ tenant_id: a.tenantId, role_mapping_id: a.mappingId, principal_id: OTHER }]);
      expect(
        await sql(
          `SELECT tenant_id FROM kernel.outbox_events WHERE event_type = 'RoleAssignmentChanged'`,
        ),
      ).toEqual([{ tenant_id: a.tenantId }, { tenant_id: a.tenantId }]);
      const finance = await ask(ADMIN, 'getRoleMapping', { mappingKey: FINANCE });
      expect(finance).toMatchObject({ id: a.mappingId, name: 'Finance approvers (A)' });
      const members = finance['members'] as { displayName?: string }[];
      expect(sorted(members.map((m) => String(m.displayName)))).toEqual([
        'Finance (A)',
        'Other (A)',
        'Shared (A)',
      ]);
      const archiveOfB = await mappingCommand(ADMIN, 'archiveRoleMapping', { key: FINANCE }, [
        { aggregate: 'role_mapping', id: b.mappingId, revision: 1 },
      ]);
      expect([archiveOfB.status, archiveOfB.body.error?.code]).toEqual([404, 'NOT_FOUND']);
      const memberOfB = await mappingMemberIdOf(b, SHARED);
      const removeOfB = await mappingCommand(
        ADMIN,
        'removeRoleMappingMember',
        { roleMemberId: memberOfB, reason: 'Cross-tenant probe' },
        [{ aggregate: 'role_member', id: memberOfB, revision: 1 }],
      );
      expect([removeOfB.status, removeOfB.body.error?.code]).toEqual([404, 'NOT_FOUND']);
      expect(await idsOf('role_mappings', a, `status = 'ARCHIVED'`)).toEqual([]);

      const ignored = metrics.getSingleMetric('pos_security_client_identity_field_ignored_total');
      const counted = ignored === undefined ? [] : (await ignored.get()).values;
      expect(Object.fromEntries(counted.map((v) => [String(v.labels['field']), v.value]))).toEqual({
        tenantId: 17,
        accountId: 17,
      });
      expect(logLines.filter((l) => l.includes('"security.client_identity_field"'))).toHaveLength(
        17,
      );
      expect(invariants).toEqual([]);
      expect(await rowsOf(b)).toEqual(before);
    } finally {
      await server.close();
    }
  });
});
