import type { AuditWriter, AuthorizationService, Clock } from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry, listFeatureFlagsQuery } from '@procedureos/kernel';
import type { CursorKey, Database, FlagReader, FlagRegistry, Secret } from '@procedureos/kernel';
import { queryDispatcher } from '../kernel/http/query-dispatcher.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';
import { getBackgroundJobHealthQuery } from '../kernel/queries/get-background-job-health.js';
import {
  GET_SYSTEM_STATUS_MAX_BODY_BYTES,
  getSystemStatusQuery,
} from '../kernel/queries/get-system-status.js';
import type { SystemInfo } from '../kernel/queries/get-system-status.js';
import { listDeadLetterItemsQuery } from '../kernel/queries/list-dead-letter-items.js';
import {
  getMyCapabilitiesQuery,
  getRoleMappingQuery,
  getRoleQuery,
  listRoleAssignmentsQuery,
  listRoleMappingsQuery,
  listRolesQuery,
  listTenantUsersQuery,
  previewRoleMappingQuery,
  searchPrincipalsQuery,
} from '../modules/iam/index.js';
import type {
  CapabilitiesService,
  PrincipalSearchSource,
  RoleMappingResolver,
} from '../modules/iam/index.js';
import { getTenantSettingsQuery } from '../modules/tenancy/index.js';

export type QueryCompositionDeps = {
  readonly info: SystemInfo;
  readonly db: Pick<Database, 'withReadTx' | 'withTenantTx'>;
  readonly flags: FlagReader;
  /** The flags `listFeatureFlags` shows (S02-DR-110). */
  readonly flagDefinitions: Pick<FlagRegistry, 'list'>;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly capabilities: Pick<CapabilitiesService, 'getMyCapabilities'>;
  readonly roleMappings: Pick<RoleMappingResolver, 'previewRoleMapping'>;
  /** Atlassian's half of `searchPrincipals`; without it the directory alone answers. */
  readonly principalSearch?: PrincipalSearchSource;
  readonly audit: Pick<AuditWriter, 'append'>;
  readonly cursorKeys: Secret<readonly CursorKey[]>;
  readonly clock: Clock;
  readonly onInvariant: (invariant: string, security: boolean) => void;
  readonly onIdentityFieldsIgnored?: (fields: readonly string[]) => void;
};

export type ComposedQueries = {
  /** Routes `POST /v1/query/{name}` to the query bus. */
  readonly dispatcher: RouteDispatcher;
  /** The sealed registry, for the startup conformance check (S03-DR-051). */
  readonly registry: QueryRegistry;
};

/**
 * The queries the `api` role serves (S02-DR-034): kernel diagnostics, `getMyCapabilities`,
 * `listFeatureFlags` (T02-021), `listDeadLetterItems` and `getBackgroundJobHealth` (T02-035),
 * and module queries as their slices land (role mappings and `previewRoleMapping`, T03-017;
 * roles, assignments, the directory and principal search, T03-013; tenant settings, T03-008).
 * The registry is sealed before the server starts.
 * `getMyCapabilities` answers any authenticated principal about itself, and `getTenantSettings`
 * any active principal of the tenant (choosing its projection by `tenant.settings.manage`), so
 * both register as kernel queries: module queries must name a permission.
 */
export function composeQueries(deps: QueryCompositionDeps): ComposedQueries {
  const registry = new QueryRegistry()
    .registerKernel(getSystemStatusQuery(deps.info))
    .registerKernel(getMyCapabilitiesQuery(deps.capabilities))
    .registerKernel(getTenantSettingsQuery(deps.authz))
    .register(listFeatureFlagsQuery(deps.flagDefinitions))
    .register(listDeadLetterItemsQuery())
    .register(getBackgroundJobHealthQuery())
    .register(previewRoleMappingQuery(deps.roleMappings))
    .register(listRoleMappingsQuery())
    .register(getRoleMappingQuery())
    .register(listRolesQuery())
    .register(getRoleQuery())
    .register(listRoleAssignmentsQuery())
    .register(listTenantUsersQuery())
    .register(searchPrincipalsQuery(deps.principalSearch))
    .seal();
  const bus = new QueryBus({
    registry,
    db: deps.db,
    flags: deps.flags,
    authz: deps.authz,
    cursors: new CursorCodec(deps.cursorKeys, deps.clock),
    audit: deps.audit,
    clock: deps.clock,
    onInvariant: deps.onInvariant,
  });
  const dispatcher = queryDispatcher({
    registry,
    bus,
    maxBodyBytes: new Map([['getSystemStatus', GET_SYSTEM_STATUS_MAX_BODY_BYTES]]),
    ...(deps.onIdentityFieldsIgnored === undefined
      ? {}
      : { onIdentityFieldsIgnored: deps.onIdentityFieldsIgnored }),
  });
  return { dispatcher, registry };
}
