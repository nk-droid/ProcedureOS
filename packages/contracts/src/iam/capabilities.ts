import type { Instant } from '../time.js';
import type { PermissionKey } from './permissions.js';
import type { ResourceRef } from './resource.js';

export const CAPABILITY_STATES = [
  'ALLOWED',
  'DENIED',
  'SOD_BLOCKED',
  'REQUIRES_DELEGATION',
  'INDETERMINATE',
] as const;
export type CapabilityState = (typeof CAPABILITY_STATES)[number];

/**
 * The states of a permission before any resource is named (S03 design §5.7 `includeTenant`, read
 * by S17 navigation, design §5.3). A permission on the tenant itself is decided on the tenant, as
 * `authorize` would. Otherwise it is `ALLOWED` when one of the caller's grants admits every
 * resource (tenant scope, constraint `ANY`), `CONDITIONAL` when the caller's grants admit only
 * some (an `OWNED`, `PARTICIPATING`, `ASSIGNED` or `SELF` constraint, or a procedure-scoped role)
 * and `DENIED` without a grant. Role-mapping bindings and separation of duties are judged per
 * resource. `CONDITIONAL` names no resource and does not say whether one exists: only the
 * caller's own grants decide it.
 */
export const TENANT_CAPABILITY_STATES = [...CAPABILITY_STATES, 'CONDITIONAL'] as const;
export type TenantCapabilityState = (typeof TENANT_CAPABILITY_STATES)[number];

/**
 * What the caller may do, for UI affordances only (S03 design §4.2): the server re-evaluates every
 * command. Resources the caller cannot see are omitted, indistinguishable from missing ones.
 */
export type CapabilityMap = {
  readonly policyVersionId: string;
  readonly evaluatedAt: Instant;
  readonly principal: string;
  /** Every catalog permission when `includeTenant` is asked for, otherwise empty. */
  readonly tenant: Readonly<Partial<Record<PermissionKey, TenantCapabilityState>>>;
  readonly resources: readonly {
    readonly ref: ResourceRef;
    readonly actions: Readonly<
      Partial<
        Record<
          PermissionKey,
          {
            readonly state: CapabilityState;
            readonly reasonKey?: string;
            readonly remediationRoleKey?: string;
          }
        >
      >
    >;
  }[];
  /** Requested refs not returned. */
  readonly omittedCount: number;
};
