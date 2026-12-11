import { ADMIN_SECTIONS } from '@procedureos/contracts';
import type { CapabilityMap, PermissionKey } from '@procedureos/contracts';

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
  // Reads S03 settings in full, which needs `tenant.settings.manage` (or `tenant.admin`).
  installation: ['tenant.admin', 'tenant.settings.manage'],
  scopes: INTEGRATIONS,
  products: INTEGRATIONS,
  graph: INTEGRATIONS,
  agents: INTEGRATIONS,
  sources: [...INTEGRATIONS, 'source.refresh'],
  jobs: INTEGRATIONS,
  health: INTEGRATIONS,
  retention: ['tenant.admin', 'retention.manage'],
  audit: ['tenant.admin', 'audit.read'],
  settings: ['tenant.admin', 'tenant.settings.manage'],
  roles: ['tenant.admin', 'roles.manage'],
  'sample-data': ['tenant.admin', 'demo.manage'],
  validation: ['validation.manage', 'claims.publish'],
};

/**
 * Sections whose screen exists. The others render "not available yet" inside the admin layout
 * until their owner's data is served (S05, S12, S15, S16, S19, S20, S22).
 */
export const BUILT_ADMIN_SECTIONS: ReadonlySet<AdminSection> = new Set([
  'installation',
  'scopes',
  'products',
  'settings',
  'roles',
]);

export function isAdminSection(value: string): value is AdminSection {
  return (ADMIN_SECTIONS as readonly string[]).includes(value);
}

/** Sections the caller's tenant-level capabilities allow, in console order. */
export function permittedAdminSections(
  caps: Pick<CapabilityMap, 'tenant'>,
): readonly AdminSection[] {
  return ADMIN_SECTIONS.filter((section) =>
    ADMIN_SECTION_RULES[section].some((key) => caps.tenant[key] === 'ALLOWED'),
  );
}
