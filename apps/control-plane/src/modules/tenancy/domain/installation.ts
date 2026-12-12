import { InstallationDetails, zAppVersion } from '@procedureos/contracts';
import type {
  AtlassianProduct,
  Environment,
  Instant,
  InstallationStatus,
  OverviewSectionData,
  PrefixedId,
  TenantId,
  TenantStatus,
} from '@procedureos/contracts';

/** A tenant with its installations, as the tenancy tables hold them. */
export type InstallationFacts = {
  readonly tenantId: TenantId;
  readonly cloudId: string;
  readonly environment: Environment;
  readonly siteUrl: string | null;
  readonly dataRegion: string;
  readonly policyVersionNo: number;
  readonly installations: readonly {
    readonly id: PrefixedId<'ins'>;
    readonly product: AtlassianProduct;
    readonly appVersion: string | null;
    readonly status: InstallationStatus;
    readonly installedAt: Instant | null;
    readonly lastSeenAt: Instant | null;
  }[];
};

/**
 * A site URL the contract admits (an Atlassian host); any other stored value is left out rather
 * than reported as the site.
 */
function reportableSiteUrl(siteUrl: string | null): string | undefined {
  if (siteUrl === null) return undefined;
  const parsed = InstallationDetails.shape.siteUrl.safeParse(siteUrl);
  return parsed.success ? parsed.data : undefined;
}

/** An app version as Forge reports them; anything else is left out. */
function reportableVersion(appVersion: string | null): string | undefined {
  return appVersion !== null && zAppVersion.safeParse(appVersion).success ? appVersion : undefined;
}

/**
 * `getInstallationDetails` (S03 design §4.6): what the tables hold, values not recorded left out,
 * never filled in.
 */
export function installationDetailsView(facts: InstallationFacts): InstallationDetails {
  const siteUrl = reportableSiteUrl(facts.siteUrl);
  return {
    tenantId: facts.tenantId,
    environment: facts.environment,
    cloudId: facts.cloudId,
    ...(siteUrl === undefined ? {} : { siteUrl }),
    installations: facts.installations.map((installation) => {
      const appVersion = reportableVersion(installation.appVersion);
      return {
        installationId: installation.id,
        product: installation.product,
        ...(appVersion === undefined ? {} : { appVersion }),
        status: installation.status,
        ...(installation.installedAt === null ? {} : { installedAt: installation.installedAt }),
        ...(installation.lastSeenAt === null ? {} : { lastSeenAt: installation.lastSeenAt }),
      };
    }),
    dataRegion: facts.dataRegion,
    policyVersionNo: facts.policyVersionNo,
  };
}

/** The overview's installation section (S03 design §5.8): codes and counts only. */
export function installationOverview(
  facts: InstallationFacts,
): OverviewSectionData<'installation'> {
  return {
    environment: facts.environment,
    products: facts.installations.map((installation) => {
      const appVersion = reportableVersion(installation.appVersion);
      return {
        product: installation.product,
        ...(appVersion === undefined ? {} : { appVersion }),
        status: installation.status,
      };
    }),
    policyVersionNo: facts.policyVersionNo,
  };
}

/** Forge module-type prefixes and the product they belong to. */
const PRODUCT_BY_MODULE_PREFIX: readonly (readonly [string, AtlassianProduct])[] = [
  ['jiraServiceManagement:', 'JSM'],
  ['jira:', 'JIRA'],
  ['confluence:', 'CONFLUENCE'],
];

/** The product an installation serves, from the module that invoked the remote. */
export function productOfModuleType(moduleType: string | null): AtlassianProduct {
  if (moduleType === null) return 'OTHER';
  const match = PRODUCT_BY_MODULE_PREFIX.find(([prefix]) => moduleType.startsWith(prefix));
  return match === undefined ? 'OTHER' : match[1];
}

/**
 * The installation context recorded for a FIT-provisioned installation: the site ARI. FITs carry
 * no install-context claim (SPK-01 Q04, 10 Dec run), so FIT-derived installations are keyed by
 * the Forge installation ID and this site ARI on every path [VERIFY: SPK-01 Q07].
 */
export function siteContextAri(cloudId: string): string {
  return `ari:cloud:platform::site/${cloudId}`;
}

export type ResolvedInstallation = {
  readonly tenantStatus: TenantStatus;
  readonly installationStatus: InstallationStatus;
};

/**
 * What a request may do with a resolved installation (S03 design §5.1–5.2): `BOUND` continues as
 * the tenant; `RESEED` finishes a provisioning that never reached `ACTIVE`; `REFUSED` leaves the
 * request unbound (uninstalled, suspended or deleted tenants and uninstalled installations; the
 * lifecycle `installed` handler reactivates, S03-DR-008).
 */
export function resolutionOutcome(row: ResolvedInstallation): 'BOUND' | 'RESEED' | 'REFUSED' {
  if (row.installationStatus !== 'ACTIVE') return 'REFUSED';
  switch (row.tenantStatus) {
    case 'ACTIVE':
      return 'BOUND';
    case 'PROVISIONING':
      return 'RESEED';
    case 'SUSPENDED':
    case 'UNINSTALLED':
    case 'PENDING_DELETION':
    case 'DELETED':
      return 'REFUSED';
  }
}
