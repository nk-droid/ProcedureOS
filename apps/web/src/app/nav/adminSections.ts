import type { ADMIN_SECTIONS } from '@procedureos/contracts';
import type { PermissionKey } from '@procedureos/contracts';
import { reachesAny } from '../capabilities/tenantCapabilities.js';
import type { TenantCapabilities } from '../capabilities/tenantCapabilities.js';

/**
 * The administration console's sections (design §5.5) and who sees each in the navigation and on
 * the `/admin` landing. A rule is any-of over tenant-level capabilities: the permission of the
 * section's action or data, plus `tenant.admin`, which implies the admin permissions
 * (`TENANT_ADMIN_IMPLIES`). Like all navigation this only hides; every section's data and actions
 * are checked by the server (S17-DR-019).
 */
export type AdminSection = (typeof ADMIN_SECTIONS)[number];

const INTEGRATIONS: readonly PermissionKey[] = ['tenant.admin', 'integrations.manage'];

export const ADMIN_SECTION_RULES: Readonly<Record<AdminSection, readonly PermissionKey[]>> = {
  // Reads S03 settings in full (`tenant.settings.manage`) and S03 installation details
  // (`integrations.manage`); each panel shows its own denied state.
  installation: ['tenant.admin', 'tenant.settings.manage', 'integrations.manage'],
  scopes: INTEGRATIONS,
  products: INTEGRATIONS,
  graph: INTEGRATIONS,
  agents: INTEGRATIONS,
  sources: [...INTEGRATIONS, 'source.refresh'],
  // S02 job health and dead-letter items need `tenant.admin` itself: `integrations.manage` alone
  // would open a section whose every query is refused.
  jobs: ['tenant.admin'],
  health: INTEGRATIONS,
  retention: ['tenant.admin', 'retention.manage'],
  audit: ['tenant.admin', 'audit.read'],
  settings: ['tenant.admin', 'tenant.settings.manage'],
  roles: ['tenant.admin', 'roles.manage'],
  'sample-data': ['tenant.admin', 'demo.manage'],
  validation: ['validation.manage', 'claims.publish'],
};

/**
 * Sections with a finished screen; the others are not offered (their URLs still resolve). Scopes
 * and connected products wait for the service that reports them, so they are not offered either.
 */
export const BUILT_ADMIN_SECTIONS: readonly AdminSection[] = [
  'installation',
  'sources',
  'jobs',
  'health',
  'settings',
  'roles',
];

/** Sections the caller's tenant-level capabilities reach, in console order. */
export function permittedAdminSections(caps: TenantCapabilities): readonly AdminSection[] {
  return BUILT_ADMIN_SECTIONS.filter((section) => reachesAny(caps, ADMIN_SECTION_RULES[section]));
}
