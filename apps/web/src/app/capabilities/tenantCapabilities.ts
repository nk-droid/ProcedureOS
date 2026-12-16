import type { CapabilityMap, PermissionKey, TenantCapabilityState } from '@procedureos/contracts';

/** Only the tenant-level states are read. */
export type TenantCapabilities = Pick<CapabilityMap, 'tenant'>;

/**
 * Whether a tenant-level state lets the shell offer an area (S17-DR-018): `ALLOWED`, or
 * `CONDITIONAL` when the caller's grants admit only some of its resources (S03 design §5.7), such
 * as the runs they take part in. A hint only: the server decides every request (S17-DR-019), and
 * an action on one record reads that record's capabilities or a server `permitted` flag
 * (S17-DR-021).
 */
export function reaches(state: TenantCapabilityState | undefined): boolean {
  return state === 'ALLOWED' || state === 'CONDITIONAL';
}

/** Any of `keys` reaches at least one resource. */
export function reachesAny(caps: TenantCapabilities, keys: readonly PermissionKey[]): boolean {
  return keys.some((key) => reaches(caps.tenant[key]));
}
