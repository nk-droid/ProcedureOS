import type { AtlassianProduct, InstallationStatus, TenantStatus } from '@procedureos/contracts';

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
