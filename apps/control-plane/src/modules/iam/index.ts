/**
 * Module `iam` public service interface (S00 §6). Owner: S03.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export { bumpPolicyVersion } from './app/policy-versioning.js';
export type {
  PolicyChange,
  PolicyVersionRef,
  PolicyVersioningDeps,
} from './app/policy-versioning.js';
export { seedTenantAuthorization } from './app/seeding.js';
export { assignRoleCommand } from './app/commands/assign-role.js';
export type { AssignRoleDeps } from './app/commands/assign-role.js';
export { revokeRoleAssignmentCommand } from './app/commands/revoke-role-assignment.js';
export type { RevokeRoleAssignmentDeps } from './app/commands/revoke-role-assignment.js';
export { ROLE_MEMBER_LOCK, registerAuditPayloadOnce } from './app/role-assignments.js';
export { createRoleMappingCommand } from './app/commands/create-role-mapping.js';
export type { CreateRoleMappingDeps } from './app/commands/create-role-mapping.js';
export { updateRoleMappingCommand } from './app/commands/update-role-mapping.js';
export type { UpdateRoleMappingDeps } from './app/commands/update-role-mapping.js';
export { archiveRoleMappingCommand } from './app/commands/archive-role-mapping.js';
export type { ArchiveRoleMappingDeps } from './app/commands/archive-role-mapping.js';
export { addRoleMappingMemberCommand } from './app/commands/add-role-mapping-member.js';
export type { AddRoleMappingMemberDeps } from './app/commands/add-role-mapping-member.js';
export { removeRoleMappingMemberCommand } from './app/commands/remove-role-mapping-member.js';
export type { RemoveRoleMappingMemberDeps } from './app/commands/remove-role-mapping-member.js';
export { ROLE_MAPPING_LOCK } from './app/role-mappings.js';
export {
  ADMINISTRATOR_ROLE_KEY,
  administrationWindow,
  claimAdministration,
} from './app/administration.js';
export type { AdministrationClaim, AdministrationWindow } from './app/administration.js';
export { getRoleQuery } from './app/queries/get-role.js';
export { listRoleAssignmentsQuery } from './app/queries/list-role-assignments.js';
export { listRolesQuery } from './app/queries/list-roles.js';
export { listTenantUsersQuery } from './app/queries/list-tenant-users.js';
export { searchPrincipalsQuery } from './app/queries/search-principals.js';
export { listRoleMappingsQuery } from './app/queries/list-role-mappings.js';
export { getRoleMappingQuery } from './app/queries/get-role-mapping.js';
export type {
  AtlassianGroup,
  AtlassianUser,
  PrincipalSearchSource,
} from './app/queries/search-principals.js';
export { IamAuthorizationService } from './app/authorization-service.js';
export type { AuthzDecisionEvent, IamAuthorizationOptions } from './app/authorization-service.js';
export { ContinuationSource } from './app/continuations.js';
export type { ContinuationSourceOptions } from './app/continuations.js';
export { conformanceViolations, registrationsOf } from './app/registration-conformance.js';
export type { OperationRegistries } from './app/registration-conformance.js';
export { describeViolation, registrationViolations } from './domain/registration-conformance.js';
export type {
  Registration,
  RegistrationKind,
  RegistrationViolation,
} from './domain/registration-conformance.js';
export { ACTIONS_BY_RESOURCE_KIND, CapabilitiesService } from './app/capabilities.js';
export type {
  CapabilitiesEvent,
  CapabilitiesOptions,
  CapabilitiesRequest,
} from './app/capabilities.js';
export {
  GROUP_FRESHNESS_SECONDS,
  GroupsUnavailableError,
  IdentityDirectory,
  MAX_CACHED_GROUPS,
} from './app/identity-directory.js';
export type {
  AccountProfile,
  DirectorySource,
  DirectorySync,
  GroupListing,
  GroupLookupEvent,
  IdentityDirectoryOptions,
} from './app/identity-directory.js';
export {
  DIRECTORY_LOOKUP_BUDGET_MS,
  GROUP_EXPANSION_BUDGET_MS,
  GatewayDirectorySource,
  GatewayGroupMemberSource,
  GatewayPrincipalSearch,
  PRINCIPAL_SEARCH_BUDGET_MS,
  RATE_LIMIT_RETRY_BUDGET_MS,
} from './infra/gateway-directory.js';
export type {
  DirectoryJiraClient,
  DirectoryJiraClients,
  GatewayDirectorySourceOptions,
  GatewayGroupMemberSourceOptions,
  GatewayPrincipalSearchOptions,
  IdentityJiraClients,
  PrincipalSearchJiraClients,
} from './infra/gateway-directory.js';
export {
  MAX_EXPANDED_GROUPS,
  MAX_GROUP_MEMBERS,
  RoleMappingResolver,
} from './app/role-mapping-resolver.js';
export type {
  GroupMember,
  GroupMemberList,
  GroupMemberSource,
  RoleMappingRequest,
  RoleMappingResolutionEvent,
  RoleMappingResolverOptions,
} from './app/role-mapping-resolver.js';
export { previewRoleMappingQuery } from './app/preview-role-mapping.js';
export { denialRejection, isVisible, shapeDenialFor } from './app/denials.js';
export type { DeniedCheck } from './app/denials.js';
export { FactsLoaderRegistrationError, FactsLoaderRegistry } from './app/facts-registry.js';
export { getMyCapabilitiesQuery } from './app/get-my-capabilities.js';
export type { AuthzFactsLoader, FactsLoaderReport } from './app/facts-registry.js';
export { PolicyStore } from './app/policy-store.js';
export type { PolicyStoreOptions } from './app/policy-store.js';
export {
  MAX_RECONNECT_DELAY_MS,
  PolicyChangeListener,
  reconnectDelayMs,
} from './infra/policy-cache.js';
export type { PolicyChangeListenerOptions, PolicyListenerEvent } from './infra/policy-cache.js';
export { authzAuditFragment } from './domain/evaluator/decision.js';
export type { SodEvaluator, SodInput, SodOutcome } from './domain/evaluator/sod.js';
export { sodEngine } from './domain/sod/rules/index.js';
export { explainDenial, readCheckOf, shapeDenial, visibilityOf } from './domain/safe-denial.js';
export type {
  DenialCode,
  DenialInput,
  DenialRemediation,
  ReadCheck,
  SafeDenial,
  Visibility,
} from './domain/safe-denial.js';
