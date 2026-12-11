import type { AccessContext, Principal, PrincipalType } from '@procedureos/contracts';
import { accessContextFor } from '../call.js';
import type { GatewayCall } from '../call.js';
import type { GatewayMode, GatewayOperationClass } from './operation-class.js';

/**
 * Gateway principal policy (S00 §7.4 and §19.9; S15 design §5.1, S15-DR-013..017). A pure table:
 * the gateway evaluates it before any upstream I/O and never retries a denied user call as the app.
 *
 * Where design §5.1 and the ratified S00 §19.9 differ, the stricter cell is encoded:
 * `LINK_METADATA_SYNC` is denied to agents (§19.9) and `HEALTH_PROBE` is denied to users (§5.1).
 */

/** A fact a cell needs before it allows the call. */
export const POLICY_REQUIREMENTS = [
  /** `AppReadScopeRegistry.isApproved` for `call.registerScope` (D-11, S15-DR-015). */
  'APPROVED_REGISTER_SCOPE',
  /** An enabled connection rule covers the target project and issue type (S15-DR-017). */
  'CONNECTION_RULE',
  /** The tenant opted in (Graph connector publish, R3). */
  'TENANT_OPT_IN',
] as const;
export type PolicyRequirement = (typeof POLICY_REQUIREMENTS)[number];

/**
 * What an allowed call may read; clients apply it at the type level. `NONE` means only the
 * principal's own Atlassian permissions limit the call.
 */
export const FIELD_RESTRICTIONS = [
  'NONE',
  /** Version and status metadata, never a body expansion (S15-DR-016). */
  'VERSION_METADATA_ONLY',
  /** Issue id, key, project and status only. */
  'LINK_METADATA_ONLY',
  /** Account IDs and group membership, never displayed. */
  'IDENTITY_METADATA_ONLY',
] as const;
export type FieldRestriction = (typeof FIELD_RESTRICTIONS)[number];

export type PolicyGrant = {
  readonly requires: readonly PolicyRequirement[];
  readonly restriction: FieldRestriction;
};

/** Allowed modes for one (operation class, principal type); a missing mode is denied. */
export type PolicyCell = Readonly<Partial<Record<GatewayMode, PolicyGrant>>>;
export type PolicyRow = Readonly<Record<PrincipalType, PolicyCell>>;

const grant = (
  restriction: FieldRestriction = 'NONE',
  ...requires: PolicyRequirement[]
): PolicyGrant => Object.freeze({ requires: Object.freeze(requires), restriction });

const DENIED: PolicyCell = Object.freeze({});
const AS_USER: PolicyCell = Object.freeze({ USER: grant() });
const row = (cells: PolicyRow): PolicyRow => Object.freeze(cells);

/** Design §5.1 by operation class and principal type. */
export const GATEWAY_POLICY: Readonly<Record<GatewayOperationClass, PolicyRow>> = Object.freeze({
  DISPLAY_READ: row({
    USER: AS_USER,
    AGENT_ON_BEHALF_OF_USER: AS_USER,
    APP: DENIED,
    SYSTEM_JOB: DENIED,
  }),
  SOURCE_IMPORT: row({
    USER: AS_USER,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: DENIED,
    SYSTEM_JOB: DENIED,
  }),
  SOURCE_VERSION_METADATA: row({
    USER: { USER: grant('VERSION_METADATA_ONLY') },
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('VERSION_METADATA_ONLY') },
    SYSTEM_JOB: { APP: grant('VERSION_METADATA_ONLY') },
  }),
  CONTEXT_RESOLUTION_INTERACTIVE: row({
    USER: AS_USER,
    AGENT_ON_BEHALF_OF_USER: AS_USER,
    APP: DENIED,
    SYSTEM_JOB: DENIED,
  }),
  CONTEXT_REFRESH_BACKGROUND: row({
    USER: DENIED,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('NONE', 'APPROVED_REGISTER_SCOPE') },
    SYSTEM_JOB: { APP: grant('NONE', 'APPROVED_REGISTER_SCOPE') },
  }),
  WORK_ITEM_WRITE: row({
    USER: { USER: grant(), APP: grant('NONE', 'CONNECTION_RULE') },
    // Agents prepare drafts only; a user confirms them (S15-DR-017).
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('NONE', 'CONNECTION_RULE') },
    SYSTEM_JOB: { APP: grant('NONE', 'CONNECTION_RULE') },
  }),
  LINK_METADATA_SYNC: row({
    USER: AS_USER,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('LINK_METADATA_ONLY') },
    SYSTEM_JOB: { APP: grant('LINK_METADATA_ONLY') },
  }),
  IDENTITY_LOOKUP: row({
    USER: AS_USER,
    AGENT_ON_BEHALF_OF_USER: AS_USER,
    APP: { APP: grant('IDENTITY_METADATA_ONLY') },
    SYSTEM_JOB: { APP: grant('IDENTITY_METADATA_ONLY') },
  }),
  HEALTH_PROBE: row({
    USER: DENIED,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant() },
    SYSTEM_JOB: { APP: grant() },
  }),
  STATUS_REFLECTION_WRITE: row({
    USER: DENIED,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('NONE', 'CONNECTION_RULE') },
    SYSTEM_JOB: { APP: grant('NONE', 'CONNECTION_RULE') },
  }),
  GRAPH_CONNECTOR_PUBLISH: row({
    USER: DENIED,
    AGENT_ON_BEHALF_OF_USER: DENIED,
    APP: { APP: grant('NONE', 'TENANT_OPT_IN') },
    SYSTEM_JOB: { APP: grant('NONE', 'TENANT_OPT_IN') },
  }),
});

/** The grant for one combination, or `undefined` when the table denies it. */
export function policyGrant(
  principalType: PrincipalType,
  operationClass: GatewayOperationClass,
  as: GatewayMode,
): PolicyGrant | undefined {
  return GATEWAY_POLICY[operationClass][principalType][as];
}

/**
 * Facts the caller resolves before evaluation. A missing fact counts as not established, so an
 * incomplete fact set denies.
 */
export type PolicyFacts = {
  readonly registerScopeApproved?: boolean;
  readonly ruleCoversTarget?: boolean;
  readonly optIn?: boolean;
  /** `ctx.tokens.user`: a user token is present for this invocation. */
  readonly userTokenAvailable?: boolean;
};

export const POLICY_DENY_REASONS = [
  'PRINCIPAL_MODE',
  'REGISTER_SCOPE',
  'RULE',
  'OPT_IN',
  'NO_USER_TOKEN',
  /** The request reads content the class and mode may not read, e.g. an app page body. */
  'FIELD_RESTRICTION',
] as const;
export type PolicyDenyReason = (typeof POLICY_DENY_REASONS)[number];

export type PolicyAllow = {
  readonly allowed: true;
  /** Always the requested mode: the policy never substitutes the app for a user. */
  readonly as: GatewayMode;
  readonly restriction: FieldRestriction;
  readonly accessContext: AccessContext;
  /** The user a `SYSTEM_JOB` continues work for, when the job names one. */
  readonly onBehalfOf?: string;
};

export type PolicyDeny = {
  readonly allowed: false;
  readonly reason: PolicyDenyReason;
  /** `UNAUTHENTICATED` only for a missing user token (E-01); every other denial is `FORBIDDEN`. */
  readonly code: 'FORBIDDEN' | 'UNAUTHENTICATED';
};

export type PolicyDecision = PolicyAllow | PolicyDeny;

/** The call fields the policy reads. */
export type PolicyCall = Pick<
  GatewayCall,
  'operationClass' | 'as' | 'registerScope' | 'workItemRule'
>;

const REQUIREMENT_CHECKS: Readonly<
  Record<
    PolicyRequirement,
    {
      readonly met: (call: PolicyCall, facts: PolicyFacts) => boolean;
      readonly deny: PolicyDenyReason;
    }
  >
> = {
  APPROVED_REGISTER_SCOPE: {
    met: (call, facts) => call.registerScope !== undefined && facts.registerScopeApproved === true,
    deny: 'REGISTER_SCOPE',
  },
  CONNECTION_RULE: {
    met: (call, facts) => call.workItemRule !== undefined && facts.ruleCoversTarget === true,
    deny: 'RULE',
  },
  TENANT_OPT_IN: { met: (_call, facts) => facts.optIn === true, deny: 'OPT_IN' },
};

const deny = (reason: PolicyDenyReason): PolicyDeny => ({
  allowed: false,
  reason,
  code: reason === 'NO_USER_TOKEN' ? 'UNAUTHENTICATED' : 'FORBIDDEN',
});

/** Pure evaluation of design §5.1; performs no I/O. */
export function evaluatePolicy(
  principal: Principal,
  call: PolicyCall,
  facts: PolicyFacts,
): PolicyDecision {
  const cell = policyGrant(principal.type, call.operationClass, call.as);
  if (cell === undefined) return deny('PRINCIPAL_MODE');
  for (const requirement of cell.requires) {
    const check = REQUIREMENT_CHECKS[requirement];
    if (!check.met(call, facts)) return deny(check.deny);
  }
  // A user call without a user token fails; it is never retried as the app (E-01).
  if (call.as === 'USER' && facts.userTokenAvailable !== true) return deny('NO_USER_TOKEN');
  const onBehalfOf = principal.type === 'SYSTEM_JOB' ? principal.onBehalfOf : undefined;
  return {
    allowed: true,
    as: call.as,
    restriction: cell.restriction,
    accessContext: accessContextFor(call.as),
    ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
  };
}
