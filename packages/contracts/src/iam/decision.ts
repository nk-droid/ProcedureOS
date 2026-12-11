import type { Principal, PrincipalType } from '../context.js';
import type { Instant } from '../time.js';
import type { GrantConstraint, PermissionKey } from './permissions.js';
import type { ResourceRef } from './resource.js';
import type { SodMode, SodResult, SodRuleKey } from './sod.js';

/** Why a decision came out as it did (S03 design §4.1). Codes only, never resource data. */
export type AuthzReason =
  | 'NO_GRANT'
  | 'CONSTRAINT_NOT_MET'
  | 'NOT_IN_ROLE_MAPPING'
  | 'ROLE_MAPPING_UNMAPPED'
  | 'PRINCIPAL_TYPE_NOT_PERMITTED'
  | 'AGENT_CONTROLLED_ACTION'
  | 'PRINCIPAL_INACTIVE'
  | 'TENANT_NOT_ACTIVE'
  | 'CONTINUATION_INVALID'
  | 'DELEGATION_EXPIRED'
  | 'DELEGATION_REVOKED'
  | 'DELEGATION_OUT_OF_SCOPE'
  | 'DELEGATOR_LACKS_PERMISSION'
  | `SOD_${SodRuleKey}`
  | 'GRANT_VIA_ROLE'
  | 'GRANT_VIA_GROUP'
  | 'GRANT_VIA_DELEGATION';

export type AuthzGrantPathEntry =
  | {
      readonly via: 'ROLE';
      readonly roleKey: string;
      readonly scope: string;
      readonly constraint: GrantConstraint;
    }
  | { readonly via: 'GROUP'; readonly groupId: string; readonly syncedAt: Instant }
  | {
      readonly via: 'ROLE_MAPPING';
      readonly mappingKey: string;
      readonly memberDecisionGrant: boolean;
    }
  | {
      readonly via: 'DELEGATION';
      readonly delegationId: string;
      readonly delegatorAccountId: string;
    };

/** How a decision was reached; recorded with controlled decisions (IAM-007). */
export type AuthzTrace = {
  readonly permission: PermissionKey;
  readonly resource: ResourceRef;
  readonly principalType: PrincipalType;
  readonly onBehalfOfAccountId?: string;
  readonly controlled: boolean;
  readonly grantPath: readonly AuthzGrantPathEntry[];
  readonly sod: readonly {
    readonly rule: SodRuleKey;
    readonly mode: SodMode;
    readonly result: SodResult;
  }[];
  readonly factsDigest: string;
  readonly evaluatedAt: Instant;
  readonly groupFreshnessSeconds?: number;
};

/** Result of `authorize` (S00 §15 plus the optional `trace`). */
export type AuthzDecision = {
  readonly allowed: boolean;
  /** Set on denials. */
  readonly code?: 'FORBIDDEN' | 'SOD_VIOLATION' | 'DELEGATION_INVALID';
  readonly policyVersionId: string;
  /** See {@link evaluatedPrincipalOf}. */
  readonly evaluatedPrincipal: string;
  readonly viaDelegationId?: string;
  readonly reasons: readonly AuthzReason[];
  readonly trace?: AuthzTrace;
};

/** The authorization part of an audit event. */
export type AuthzAuditFragment = { readonly decision: 'ALLOW' | 'DENY' } & Omit<
  AuthzDecision,
  'trace'
> &
  AuthzTrace;

/**
 * Stable principal reference for decisions and audits (S03 design §4.1): `user:<accountId>`,
 * `agent:<ROVO|MCP>:<toolKey>:user:<accountId>`, `app:<reason>`, `job:<jobKey>[:for:<accountId>]`.
 */
export function evaluatedPrincipalOf(principal: Principal): string {
  switch (principal.type) {
    case 'USER':
      return `user:${principal.accountId}`;
    case 'AGENT_ON_BEHALF_OF_USER':
      return `agent:${principal.agent}:${principal.toolKey}:user:${principal.accountId}`;
    case 'APP':
      return `app:${principal.reason}`;
    case 'SYSTEM_JOB':
      return principal.onBehalfOf === undefined
        ? `job:${principal.jobKey}`
        : `job:${principal.jobKey}:for:${principal.onBehalfOf}`;
  }
}
