import {
  INSTALLATION_STATUSES,
  TENANT_STATUSES,
  defaultDemoDataEnabled,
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
