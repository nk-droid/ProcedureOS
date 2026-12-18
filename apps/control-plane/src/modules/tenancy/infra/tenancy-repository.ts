import {
  INSTALLATION_STATUSES,
  TENANT_STATUSES,
  defaultDemoDataEnabled,
  formatInstant,
} from '@procedureos/contracts';
import type {
  AtlassianProduct,
  Environment,
  Instant,
  InstallationStatus,
  PrefixedId,
  ProvisioningSource,
  TenantId,
  TenantStatus,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, moduleDb } from '@procedureos/kernel';
import type { SettingsValues, TenantSettings } from '../domain/settings.js';
import type { TenancyTables } from './schema.js';

/** `last_seen_at` is written at most once per 5 minutes per installation (S03-DR-010). */
export const LAST_SEEN_INTERVAL_MS = 5 * 60_000;

const db = (tx: Tx) => moduleDb<TenancyTables>(tx);

function tenantStatus(value: string): TenantStatus {
  if ((TENANT_STATUSES as readonly string[]).includes(value)) return value as TenantStatus;
  throw new KernelInvariantError('tenancy.unknown_status', `unknown tenant status ${value}`);
}

function installationStatus(value: string): InstallationStatus {
  if ((INSTALLATION_STATUSES as readonly string[]).includes(value)) {
    return value as InstallationStatus;
  }
  throw new KernelInvariantError('tenancy.unknown_status', `unknown installation status ${value}`);
}

export type InstallationRow = {
  readonly tenantId: TenantId;
  readonly installationId: PrefixedId<'ins'>;
  readonly tenantStatus: TenantStatus;
  readonly installationStatus: InstallationStatus;
};

type ResolveRow = {
  tenant_id: string;
  installation_id: string;
  tenant_status: string;
  installation_status: string;
};

/**
 * The tenant behind a Forge installation, through the `SECURITY DEFINER` resolver function
 * (migration 0006); works before the transaction is bound to a tenant.
 */
export async function resolveInstallation(
  unbound: Tx,
  installationId: string,
  installationContext: string,
): Promise<InstallationRow | null> {
  const row = await db(unbound)
    .selectFrom((eb) =>
      eb
        .fn<ResolveRow>('tenancy.resolve_installation', [
          eb.val(installationId),
          eb.val(installationContext),
        ])
        .as('r'),
    )
    .select(['r.tenant_id', 'r.installation_id', 'r.tenant_status', 'r.installation_status'])
    .executeTakeFirst();
  return row === undefined
    ? null
    : {
        tenantId: row.tenant_id as TenantId,
        installationId: row.installation_id as PrefixedId<'ins'>,
        tenantStatus: tenantStatus(row.tenant_status),
        installationStatus: installationStatus(row.installation_status),
      };
}

export type ProvisionInput = {
  readonly tenantId: TenantId;
  readonly cloudId: string;
  readonly environment: Environment;
  readonly dataRegion: string;
  readonly siteUrl: string | null;
  readonly installationRowId: PrefixedId<'ins'>;
  readonly installationId: string;
  readonly installationContext: string;
  readonly product: AtlassianProduct;
  readonly appId: string;
  readonly environmentId: string;
  readonly appVersion: string | null;
  readonly apiBaseUrl: string | null;
  readonly provisionedVia: ProvisioningSource;
};

export type ProvisionedRow = {
  readonly tenantId: TenantId;
  readonly installationId: PrefixedId<'ins'>;
  readonly tenantStatus: TenantStatus;
  readonly tenantCreated: boolean;
  readonly installationCreated: boolean;
};

type ProvisionRow = {
  tenant_id: string;
  installation_id: string;
  tenant_status: string;
  tenant_created: boolean;
  installation_created: boolean;
};

/**
 * Creates the tenant for (cloudId, environment) and the installation unless they exist (migration
 * 0006, S03-DR-005). Concurrent callers wait on the unique indexes and get the same rows.
 */
export async function provisionInstallation(
  unbound: Tx,
  input: ProvisionInput,
): Promise<ProvisionedRow> {
  const row = await db(unbound)
    .selectFrom((eb) =>
      eb
        .fn<ProvisionRow>('tenancy.provision_tenant', [
          eb.val(input.tenantId),
          eb.val(input.cloudId),
          eb.val(input.environment),
          eb.val(input.dataRegion),
          eb.val(input.siteUrl),
          eb.val(input.installationRowId),
          eb.val(input.installationId),
          eb.val(input.installationContext),
          eb.val(input.product),
          eb.val(input.appId),
          eb.val(input.environmentId),
          eb.val(input.appVersion),
          eb.val(input.apiBaseUrl),
          eb.val(input.provisionedVia),
        ])
        .as('p'),
    )
    .select([
      'p.tenant_id',
      'p.installation_id',
      'p.tenant_status',
      'p.tenant_created',
      'p.installation_created',
    ])
    .executeTakeFirstOrThrow();
  return {
    tenantId: row.tenant_id as TenantId,
    installationId: row.installation_id as PrefixedId<'ins'>,
    tenantStatus: tenantStatus(row.tenant_status),
    tenantCreated: row.tenant_created,
    installationCreated: row.installation_created,
  };
}

/** Settings with the environment's defaults (S03-DR-019), unless the tenant has them. */
export async function ensureTenantSettings(tx: Tx, tenantId: TenantId, environment: Environment) {
  await db(tx)
    .insertInto('tenant_settings')
    .values({ tenant_id: tenantId, demo_data_enabled: defaultDemoDataEnabled(environment) })
    .onConflict((oc) => oc.column('tenant_id').doNothing())
    .execute();
}

const SETTINGS_COLUMNS = [
  'org_name',
  'timezone',
  'default_language',
  'date_format',
  'time_format',
  'week_start',
  'demo_data_enabled',
  'demo_namespaces_allowed',
  'ai_assistance_enabled',
  'app_context_grants',
  'environment_overrides',
  'publication_policy',
  'uninstall_grace_days',
  'revision',
] as const;

type SettingsRow = {
  org_name: string;
  timezone: string;
  default_language: TenantSettings['defaultLanguage'];
  date_format: TenantSettings['dateFormat'];
  time_format: TenantSettings['timeFormat'];
  week_start: number;
  demo_data_enabled: boolean;
  demo_namespaces_allowed: string[];
  ai_assistance_enabled: boolean;
  app_context_grants: TenantSettings['appContextGrants'];
  environment_overrides: TenantSettings['environmentOverrides'];
  publication_policy: TenantSettings['publicationPolicy'];
  uninstall_grace_days: number;
  revision: string;
};

function settingsOf(row: SettingsRow): TenantSettings {
  return {
    orgName: row.org_name,
    timezone: row.timezone,
    defaultLanguage: row.default_language,
    dateFormat: row.date_format,
    timeFormat: row.time_format,
    weekStart: row.week_start,
    demoDataEnabled: row.demo_data_enabled,
    demoNamespacesAllowed: row.demo_namespaces_allowed,
    aiAssistanceEnabled: row.ai_assistance_enabled,
    appContextGrants: row.app_context_grants,
    environmentOverrides: row.environment_overrides,
    publicationPolicy: row.publication_policy,
    uninstallGraceDays: row.uninstall_grace_days,
    revision: Number(row.revision),
  };
}

/** The tenant's settings; `null` only before provisioning wrote them. */
export async function readTenantSettings(
  tx: Tx,
  tenantId: TenantId,
): Promise<TenantSettings | null> {
  const row = await db(tx)
    .selectFrom('tenant_settings')
    .select(SETTINGS_COLUMNS)
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  return row === undefined ? null : settingsOf(row);
}

export type SettingsWrite = {
  /** The revision the caller locked (`expected`); the row is written only at it. */
  readonly revision: number;
  readonly values: SettingsValues;
  readonly now: Instant;
};

/**
 * Writes changed presentation settings and moves the row to the next revision; `null` when the
 * row is no longer at `write.revision`. The caller holds the row lock.
 */
export async function writeTenantSettings(
  tx: Tx,
  tenantId: TenantId,
  write: SettingsWrite,
): Promise<TenantSettings | null> {
  const { values } = write;
  const row = await db(tx)
    .updateTable('tenant_settings')
    .set({
      ...(values.orgName === undefined ? {} : { org_name: values.orgName }),
      ...(values.timezone === undefined ? {} : { timezone: values.timezone }),
      ...(values.defaultLanguage === undefined ? {} : { default_language: values.defaultLanguage }),
      ...(values.dateFormat === undefined ? {} : { date_format: values.dateFormat }),
      ...(values.timeFormat === undefined ? {} : { time_format: values.timeFormat }),
      ...(values.weekStart === undefined ? {} : { week_start: values.weekStart }),
      revision: write.revision + 1,
      updated_at: write.now,
    })
    .where('tenant_id', '=', tenantId)
    .where('revision', '=', String(write.revision))
    .returning(SETTINGS_COLUMNS)
    .executeTakeFirst();
  return row === undefined ? null : settingsOf(row);
}

/**
 * Moves a `PROVISIONING` tenant to `ACTIVE`; false when another transaction already did. Runs
 * after the IAM seed, which holds the tenant row lock.
 */
export async function activateTenant(tx: Tx, tenantId: TenantId, now: Instant): Promise<boolean> {
  const q = db(tx);
  const current = await q
    .selectFrom('tenants')
    .select(['status', 'revision'])
    .where('id', '=', tenantId)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  if (current.status !== 'PROVISIONING') return false;
  await q
    .updateTable('tenants')
    .set({ status: 'ACTIVE', revision: Number(current.revision) + 1, updated_at: now })
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  return true;
}

/** At most this many installations are read: the active ones first, then the newest. */
export const MAX_LISTED_INSTALLATIONS = 16;

export type InstallationRecord = {
  readonly id: PrefixedId<'ins'>;
  readonly product: AtlassianProduct;
  readonly appVersion: string | null;
  readonly status: InstallationStatus;
  readonly installedAt: Instant | null;
  readonly lastSeenAt: Instant | null;
};

/** A tenant's identity, site and policy version with its installations. */
export type TenantInstallationRecord = {
  readonly tenantId: TenantId;
  readonly cloudId: string;
  readonly environment: Environment;
  readonly siteUrl: string | null;
  readonly dataRegion: string;
  readonly policyVersionNo: number;
  readonly installations: readonly InstallationRecord[];
};

const instantOf = (value: Date | null): Instant | null =>
  value === null ? null : formatInstant(value);

/** The tenant's recorded site URL (`https://<site>`); `null` when unknown. */
export async function readTenantSiteUrl(tx: Tx, tenantId: TenantId): Promise<string | null> {
  const row = await db(tx)
    .selectFrom('tenants')
    .select('site_url')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  return row?.site_url ?? null;
}

/** The tenant and up to {@link MAX_LISTED_INSTALLATIONS} of its installations; `null`: no tenant. */
export async function readInstallationDetails(
  tx: Tx,
  tenantId: TenantId,
): Promise<TenantInstallationRecord | null> {
  const q = db(tx);
  const tenant = await q
    .selectFrom('tenants')
    .select(['cloud_id', 'environment', 'site_url', 'data_region', 'current_policy_version_no'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  if (tenant === undefined) return null;
  const rows = await q
    .selectFrom('tenant_installations')
    .select(['id', 'product', 'app_version', 'status', 'installed_at', 'last_seen_at'])
    .where('tenant_id', '=', tenantId)
    // `ACTIVE` sorts before `UNINSTALLED`.
    .orderBy('status')
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .limit(MAX_LISTED_INSTALLATIONS)
    .execute();
  return {
    tenantId,
    cloudId: tenant.cloud_id,
    environment: tenant.environment,
    siteUrl: tenant.site_url,
    dataRegion: tenant.data_region,
    policyVersionNo: Number(tenant.current_policy_version_no),
    installations: rows.map((row) => ({
      id: row.id as PrefixedId<'ins'>,
      product: row.product,
      appVersion: row.app_version,
      status: installationStatus(row.status),
      installedAt: instantOf(row.installed_at),
      lastSeenAt: instantOf(row.last_seen_at),
    })),
  };
}

/**
 * Records that the tenant's installation was seen, at most once per {@link LAST_SEEN_INTERVAL_MS}.
 * An installation of another tenant is left alone even where RLS is not in force.
 */
export async function touchLastSeen(
  tx: Tx,
  tenantId: TenantId,
  installationId: PrefixedId<'ins'>,
  now: Instant,
): Promise<void> {
  const staleBefore = new Date(Date.parse(now) - LAST_SEEN_INTERVAL_MS);
  await db(tx)
    .updateTable('tenant_installations')
    .set({ last_seen_at: now })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', installationId)
    .where((eb) => eb.or([eb('last_seen_at', 'is', null), eb('last_seen_at', '<', staleBefore)]))
    .execute();
}

/**
 * Creates a `PROVISIONING` sample tenant owned by the bound live tenant, through the `SECURITY
 * DEFINER` function of migration 0032 (the bound tenant must be an ACTIVE live tenant).
 */
export async function provisionSampleTenant(
  tx: Tx,
  input: { readonly tenantId: TenantId; readonly cloudId: string },
): Promise<TenantId> {
  const row = await db(tx)
    .selectFrom((eb) =>
      eb
        .fn<{ id: string }>('tenancy.provision_sample_tenant', [
          eb.val(input.tenantId),
          eb.val(input.cloudId),
        ])
        .as('id'),
    )
    .selectAll()
    .executeTakeFirstOrThrow();
  return Object.values(row)[0] as TenantId;
}

/** The bound tenant's kind and owner, `null` outside a tenant; `lock` locks its row. */
export async function readTenantKind(
  tx: Tx,
  tenantId: TenantId,
  options: { readonly lock?: boolean } = {},
): Promise<{ readonly kind: 'LIVE' | 'SAMPLE'; readonly sampleOf: TenantId | null } | null> {
  let query = db(tx)
    .selectFrom('tenants')
    .select(['kind', 'sample_of_tenant_id'])
    .where('id', '=', tenantId);
  // Serializes the tenant's sample-workspace changes (the pointer row may not exist yet).
  if (options.lock === true) query = query.forNoKeyUpdate();
  const row = await query.executeTakeFirst();
  return row === undefined
    ? null
    : { kind: row.kind, sampleOf: row.sample_of_tenant_id as TenantId | null };
}

/**
 * Suspends the bound sample tenant, superseded by its replacement (a reset): pos_app has no DELETE,
 * so a retired sample stays, unreachable. Returns whether this call changed it.
 */
export async function retireSampleTenant(
  tx: Tx,
  input: { readonly tenantId: TenantId; readonly supersededBy: TenantId; readonly now: Instant },
): Promise<boolean> {
  const q = db(tx);
  const current = await q
    .selectFrom('tenants')
    .select(['status', 'revision', 'kind'])
    .where('id', '=', input.tenantId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (current?.kind !== 'SAMPLE' || current.status === 'SUSPENDED') {
    return false;
  }
  await q
    .updateTable('tenants')
    .set({
      status: 'SUSPENDED',
      status_reason: 'pos.sample.retired',
      superseded_by_tenant_id: input.supersededBy,
      revision: Number(current.revision) + 1,
      updated_at: input.now,
    })
    .where('id', '=', input.tenantId)
    .executeTakeFirstOrThrow();
  return true;
}
