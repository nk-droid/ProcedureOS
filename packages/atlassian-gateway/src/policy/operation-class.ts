/**
 * What a gateway call does and whose Atlassian identity it uses (S15 design §4.1, S15-DR-012).
 * Every call declares both; the principal policy decides whether the pair is allowed.
 */

export const GATEWAY_OPERATION_CLASSES = [
  'DISPLAY_READ',
  'SOURCE_IMPORT',
  'SOURCE_VERSION_METADATA',
  'CONTEXT_RESOLUTION_INTERACTIVE',
  'CONTEXT_REFRESH_BACKGROUND',
  'WORK_ITEM_WRITE',
  'LINK_METADATA_SYNC',
  'IDENTITY_LOOKUP',
  'HEALTH_PROBE',
  /** R2. */
  'STATUS_REFLECTION_WRITE',
  /** R3. */
  'GRAPH_CONNECTOR_PUBLISH',
] as const;
export type GatewayOperationClass = (typeof GATEWAY_OPERATION_CLASSES)[number];

/** `USER`: the invoking user's Atlassian identity. `APP`: the app's own identity. */
export const GATEWAY_MODES = ['USER', 'APP'] as const;
export type GatewayMode = (typeof GATEWAY_MODES)[number];
