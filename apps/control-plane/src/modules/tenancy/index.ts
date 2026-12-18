/**
 * Module `tenancy` public service interface (S00 §6). Owner: S03.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export { TenancyTenantResolver } from './app/tenant-resolver.js';
export type {
  ResolutionEvent,
  ResolutionOutcome,
  TenancyTenantResolverOptions,
} from './app/tenant-resolver.js';
export {
  SiteAdminCheckUnavailableError,
  claimTenantAdministrationCommand,
} from './app/commands/claim-tenant-administration.js';
export type {
  ClaimTenantAdministrationDeps,
  SiteAdminCheck,
} from './app/commands/claim-tenant-administration.js';
export {
  TENANT_SETTINGS_LOCK,
  updateTenantSettingsCommand,
} from './app/commands/update-tenant-settings.js';
export type { UpdateTenantSettingsDeps } from './app/commands/update-tenant-settings.js';
export { getTenantSettingsQuery } from './app/queries/get-tenant-settings.js';
export { getInstallationDetailsQuery } from './app/queries/get-installation-details.js';
export { getAdminHealthOverviewQuery } from './app/queries/get-admin-health-overview.js';
export {
  AdminOverviewAggregator,
  LAST_GOOD_MAX_AGE_MS,
  PROVIDER_TIMEOUT_MS,
  S03_OVERVIEW_PROVIDERS,
} from './app/admin-overview.js';
export type {
  AdminOverviewOptions,
  AdminOverviewProviders,
  ProviderFailure,
  ProviderFailureReason,
  ProviderScope,
  SectionProvider,
} from './app/admin-overview.js';
export { GatewaySiteAdminCheck, SITE_ADMIN_CHECK_BUDGET_MS } from './infra/site-admin-check.js';
export {
  provisionSampleTenant,
  readTenantKind,
  readTenantSiteUrl,
  retireSampleTenant,
} from './infra/tenancy-repository.js';
export { completeSampleProvisioning } from './app/provisioning.js';
export type { ProvisioningDeps } from './app/provisioning.js';
export type {
  GatewaySiteAdminCheckOptions,
  SiteAdminJiraClients,
} from './infra/site-admin-check.js';
