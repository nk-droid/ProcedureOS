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
 * What the caller may do, for UI affordances only (S03 design §4.2): the server re-evaluates every
 * command. Resources the caller cannot see are omitted, indistinguishable from missing ones.
 */
export type CapabilityMap = {
  readonly policyVersionId: string;
  readonly evaluatedAt: Instant;
  readonly principal: string;
  readonly tenant: Readonly<Partial<Record<PermissionKey, CapabilityState>>>;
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
