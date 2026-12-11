import type {
  AddRoleMappingMemberPayload,
  AddRoleMappingMemberResult,
  ArchiveRoleMappingPayload,
  AssignRolePayload,
  AssignRoleResult,
  ClaimTenantAdministrationResult,
  CreateRoleMappingPayload,
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  GetRoleMappingParams,
  GetRoleMappingResult,
  ListRoleAssignmentsParams,
  ListRoleMappingsParams,
  ListRolesParams,
  Page,
  PreviewRoleMappingParams,
  PreviewRoleMappingResult,
  RemoveRoleMappingMemberPayload,
  RemoveRoleMappingMemberResult,
  RevokeRoleAssignmentPayload,
  RevokeRoleAssignmentResult,
  RoleAssignmentView,
  RoleMappingChangeResult,
  RoleMappingView,
  RoleView,
  SearchPrincipalsParams,
  SearchPrincipalsResult,
  SystemStatus,
  TenantSettingsView,
  UpdateRoleMappingPayload,
  UpdateTenantSettingsPayload,
  UpdateTenantSettingsResult,
} from '@procedureos/contracts';

/**
 * Typed operations the UI calls, keyed by query/command name. Types come from the owners'
 * contracts; add an entry when an owner publishes a query or command the UI uses.
 */
export type QueryCatalog = {
  getSystemStatus: { params: Record<string, never>; result: SystemStatus };
  getMyCapabilities: { params: GetMyCapabilitiesParams; result: GetMyCapabilitiesResult };
  previewRoleMapping: { params: PreviewRoleMappingParams; result: PreviewRoleMappingResult };
  getTenantSettings: { params: Record<string, never>; result: TenantSettingsView };
  listRoles: { params: ListRolesParams; result: Page<RoleView> };
  listRoleAssignments: { params: ListRoleAssignmentsParams; result: Page<RoleAssignmentView> };
  searchPrincipals: { params: SearchPrincipalsParams; result: SearchPrincipalsResult };
  listRoleMappings: { params: ListRoleMappingsParams; result: Page<RoleMappingView> };
  getRoleMapping: { params: GetRoleMappingParams; result: GetRoleMappingResult };
};
export type QueryName = keyof QueryCatalog;
export type QueryParams<Q extends QueryName> = QueryCatalog[Q]['params'];
export type QueryResult<Q extends QueryName> = QueryCatalog[Q]['result'];

export type CommandCatalog = {
  updateTenantSettings: {
    payload: UpdateTenantSettingsPayload;
    result: UpdateTenantSettingsResult;
  };
  claimTenantAdministration: {
    payload: Record<string, never>;
    result: ClaimTenantAdministrationResult;
  };
  assignRole: { payload: AssignRolePayload; result: AssignRoleResult };
  revokeRoleAssignment: {
    payload: RevokeRoleAssignmentPayload;
    result: RevokeRoleAssignmentResult;
  };
  createRoleMapping: { payload: CreateRoleMappingPayload; result: RoleMappingChangeResult };
  updateRoleMapping: { payload: UpdateRoleMappingPayload; result: RoleMappingChangeResult };
  archiveRoleMapping: { payload: ArchiveRoleMappingPayload; result: RoleMappingChangeResult };
  addRoleMappingMember: {
    payload: AddRoleMappingMemberPayload;
    result: AddRoleMappingMemberResult;
  };
  removeRoleMappingMember: {
    payload: RemoveRoleMappingMemberPayload;
    result: RemoveRoleMappingMemberResult;
  };
};
export type CommandName = keyof CommandCatalog;
export type CommandPayload<C extends CommandName> = CommandCatalog[C]['payload'];
export type CommandResult<C extends CommandName> = CommandCatalog[C]['result'];
