import type { PrefixedId } from '../ids.js';

/** `ins_` row of `tenant_installations` (S03-DR-002). `TenantId` lives in `ids.ts`. */
export type InstallationId = PrefixedId<'ins'>;

/** Tenant lifecycle (S03-DR-006, S03 design §5.1). */
export const TENANT_STATUSES = [
  'PROVISIONING',
  'ACTIVE',
  'SUSPENDED',
  'UNINSTALLED',
  'PENDING_DELETION',
  'DELETED',
] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

export const INSTALLATION_STATUSES = ['ACTIVE', 'UNINSTALLED'] as const;
export type InstallationStatus = (typeof INSTALLATION_STATUSES)[number];

/** How a tenant or installation first appeared (S03-DR-005). */
export const PROVISIONING_SOURCES = ['LIFECYCLE_EVENT', 'FIRST_INVOCATION'] as const;
export type ProvisioningSource = (typeof PROVISIONING_SOURCES)[number];

export const ATLASSIAN_PRODUCTS = ['JIRA', 'CONFLUENCE', 'JSM', 'OTHER'] as const;
export type AtlassianProduct = (typeof ATLASSIAN_PRODUCTS)[number];

/** Who noticed an uninstall (S03-DR-007). */
export const UNINSTALL_DETECTION_SOURCES = [
  'LIFECYCLE_EVENT',
  'GATEWAY_REVOCATION',
  'OPERATOR',
] as const;
export type UninstallDetectionSource = (typeof UNINSTALL_DETECTION_SOURCES)[number];

/** `tenant_users.account_type` (S03-DR-022). Only `atlassian` accounts receive default grants. */
export const ACCOUNT_TYPES = ['atlassian', 'customer', 'app', 'unknown'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const TENANT_USER_STATUSES = ['ACTIVE', 'INACTIVE', 'UNKNOWN'] as const;
export type TenantUserStatus = (typeof TENANT_USER_STATUSES)[number];

/** Atlassian account IDs: `557058:<uuid>`, 24 hex characters, or `qm:…` for JSM customers. */
export const ATLASSIAN_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;

/** Atlassian cloud IDs are UUIDs; the pattern stays permissive until SPK-01 confirms the form. */
export const CLOUD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
