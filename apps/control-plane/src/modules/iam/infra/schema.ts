import type { ColumnType, Generated } from 'kysely';

/**
 * Kysely types for the tables the iam module reads and writes (migrations 0005, 0007, 0008).
 * `bigint` columns arrive as strings from node-postgres; `jsonb` columns are written as JSON text.
 */
type BigIntColumn = ColumnType<string, number | string, number | string>;
type JsonColumn<T> = ColumnType<T, string, string>;
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;

export type StoredPermissionGrant = { readonly key: string; readonly constraint: string };

/** The policy pointer and template columns of `tenants`; the row itself belongs to tenancy. */
export type TenantsTable = {
  id: ColumnType<string, never, never>;
  status: ColumnType<string, never, never>;
  template_version: ColumnType<number, never, number>;
  current_policy_version_id: ColumnType<string | null, never, string | null>;
  current_policy_version_no: ColumnType<string, never, number | string>;
  revision: ColumnType<string, never, number | string>;
  updated_at: ColumnType<Date, never, Date | string>;
};

export type TenantSettingsTable = {
  tenant_id: ColumnType<string, never, never>;
  app_context_grants: ColumnType<unknown, never, never>;
  publication_policy: ColumnType<unknown, never, never>;
};

export type RolesTable = {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  description: Generated<string>;
  kind: 'TEMPLATE' | 'CUSTOM';
  template_version: number | null;
  permissions: JsonColumn<StoredPermissionGrant[]>;
  status: Generated<'ACTIVE' | 'ARCHIVED'>;
  namespace: string | null;
  created_by: string;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: Generated<string>;
};

export type RoleMappingsTable = {
  id: string;
  tenant_id: string;
  key: string;
  name: string;
  description: Generated<string>;
  purpose: Generated<'APPROVAL' | 'TASK' | 'BOTH'>;
  required_permissions: string[];
  status: Generated<'ACTIVE' | 'ARCHIVED'>;
  namespace: Generated<string | null>;
  created_by: string;
  created_at: CreatedAt;
  updated_at: Timestamp;
  revision: ColumnType<string, number | string | undefined, number | string>;
};

export type RoleMembersTable = {
  id: string;
  tenant_id: string;
  role_id: string | null;
  role_mapping_id: string | null;
  principal_type: 'USER' | 'GROUP';
  principal_id: string;
  /** CONFIDENTIAL, presentation only (migration 0007). */
  principal_display_cache: Generated<string | null>;
  scope_kind: Generated<'TENANT' | 'PROCEDURE' | 'ORG_UNIT'>;
  scope_id: string | null;
  member_decision_grant: Generated<boolean>;
  valid_from: Timestamp;
  valid_until: Date | null;
  status: Generated<'ACTIVE' | 'REVOKED'>;
  granted_by: string;
  granted_at: Timestamp;
  revoked_by: ColumnType<string | null, string | null | undefined, string>;
  revoked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string>;
  revocation_reason: ColumnType<string | null, string | null | undefined, string>;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
  revision: ColumnType<string, number | string | undefined, number | string>;
};

export type SodPoliciesTable = {
  id: string;
  tenant_id: string;
  rule_key: string;
  scope_kind: Generated<'TENANT' | 'PROCEDURE'>;
  scope_id: string | null;
  mode: Generated<'ENFORCE' | 'DISABLED'>;
  locked: Generated<boolean>;
  parameters: JsonColumn<Record<string, unknown>>;
  created_at: CreatedAt;
  updated_at: Timestamp;
};

export type DelegationsTable = {
  id: string;
  tenant_id: string;
  delegator_account_id: string;
  delegate_account_id: string;
  permissions: string[];
  resource_scope: unknown;
  valid_from: Date;
  valid_until: Date;
  status: Generated<'ACTIVE' | 'REVOKED'>;
};

export type AuthorizationPolicyVersionsTable = {
  id: string;
  tenant_id: string;
  version_no: BigIntColumn;
  content_hash: string;
  content: ColumnType<unknown, string | null, never>;
  content_gzip: ColumnType<Buffer | null, Buffer | null, never>;
  cause: string;
  caused_by_command: string;
  correlation_id: string;
  created_by: string;
  created_at: CreatedAt;
};

/**
 * The directory columns authorization reads and the identity directory keeps (JIT rows, group and
 * display-name caches, T03-015); tenancy owns the table. Identity columns are never updated.
 */
export type TenantUsersTable = {
  tenant_id: ColumnType<string, string, never>;
  account_id: ColumnType<string, string, never>;
  account_type: ColumnType<string, string | undefined, string>;
  status: ColumnType<string, string | undefined, string>;
  display_name_cache: ColumnType<string | null, string | null | undefined, string | null>;
  group_memberships: ColumnType<unknown, string | null | undefined, string | null>;
  status_checked_at: ColumnType<Date | null, Date | string | null | undefined, Date | string>;
  first_seen_at: ColumnType<Date, never, never>;
  last_seen_at: ColumnType<Date | null, never, Date | string>;
  updated_at: ColumnType<Date, never, Date | string>;
};

export type IamTables = {
  tenants: TenantsTable;
  tenant_settings: TenantSettingsTable;
  tenant_users: TenantUsersTable;
  roles: RolesTable;
  role_mappings: RoleMappingsTable;
  role_members: RoleMembersTable;
  sod_policies: SodPoliciesTable;
  delegations: DelegationsTable;
  authorization_policy_versions: AuthorizationPolicyVersionsTable;
};
