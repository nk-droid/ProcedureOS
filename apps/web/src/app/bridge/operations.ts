import type {
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  PreviewRoleMappingParams,
  PreviewRoleMappingResult,
  SystemStatus,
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
};
export type QueryName = keyof QueryCatalog;
export type QueryParams<Q extends QueryName> = QueryCatalog[Q]['params'];
export type QueryResult<Q extends QueryName> = QueryCatalog[Q]['result'];

export type CommandCatalog = {
  updateTenantSettings: {
    payload: UpdateTenantSettingsPayload;
    result: UpdateTenantSettingsResult;
  };
};
export type CommandName = keyof CommandCatalog;
export type CommandPayload<C extends CommandName> = CommandCatalog[C]['payload'];
export type CommandResult<C extends CommandName> = CommandCatalog[C]['result'];
