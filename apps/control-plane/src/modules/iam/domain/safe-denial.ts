import {
  DEFAULT_ROLE_TEMPLATES,
  ERROR_CATALOG,
  MESSAGES_EN,
  READ_PERMISSION_BY_RESOURCE_KIND,
  ROLE_TEMPLATE_KEYS,
  SOD_RULE_KEYS,
} from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  AuthzReason,
  MessageKey,
  PermissionKey,
  ResourceKind,
  ResourceRef,
  RoleTemplateKey,
  SodRuleKey,
} from '@procedureos/contracts';
import { bindingOf, mappingKeyOf } from './evaluator/facts.js';

/**
 * Safe denial (S03 design §6.3, S03-DR-050, IAM-009): a caller who may not see a resource gets the
 * same `NOT_FOUND` as for a missing one; any other denial carries a static `pos.authz.*` text and a
 * `CONTACT_ROLE` remediation naming a role key, never resource content.
 */

/** What a caller needs to learn that a resource of a kind exists. */
export type Visibility =
  /** Any principal of the tenant; the resource must be the caller's tenant itself. */
  | { readonly kind: 'TENANT_MEMBER' }
  | { readonly kind: 'PERMISSION'; readonly permission: PermissionKey }
  /** The kind has no read mapping: invisible to everyone. */
  | { readonly kind: 'NEVER' };

const NEVER: Visibility = Object.freeze({ kind: 'NEVER' });
const TENANT_MEMBER: Visibility = Object.freeze({ kind: 'TENANT_MEMBER' });

export function visibilityOf(kind: ResourceKind): Visibility {
  const readPermissions: Readonly<Record<string, PermissionKey | null | undefined>> =
    READ_PERMISSION_BY_RESOURCE_KIND;
  if (!Object.prototype.hasOwnProperty.call(readPermissions, kind)) return NEVER;
  const permission = readPermissions[kind];
  if (permission === undefined) return NEVER;
  return permission === null ? TENANT_MEMBER : { kind: 'PERMISSION', permission };
}

/** How to decide whether the caller may see one resource. */
export type ReadCheck =
  | { readonly kind: 'VISIBLE' }
  /** Another tenant, or a kind without a read mapping. */
  | { readonly kind: 'HIDDEN' }
  /** Visible when this permission is allowed on the resource. */
  | { readonly kind: 'CHECK'; readonly permission: PermissionKey };

const VISIBLE: ReadCheck = Object.freeze({ kind: 'VISIBLE' });
const HIDDEN: ReadCheck = Object.freeze({ kind: 'HIDDEN' });

/**
 * The read check for `resource` as seen from `tenantId` (S03 design §6.3). Safe denial and
 * `getMyCapabilities` both use it, so a resource is concealed exactly when it is omitted.
 */
export function readCheckOf(resource: ResourceRef, tenantId: string): ReadCheck {
  const visibility = visibilityOf(resource.kind);
  if (visibility.kind === 'NEVER') return HIDDEN;
  if (visibility.kind === 'TENANT_MEMBER') {
    return resource.kind !== 'TENANT' || resource.id === tenantId ? VISIBLE : HIDDEN;
  }
  return { kind: 'CHECK', permission: visibility.permission };
}

export type DenialCode = 'FORBIDDEN' | 'SOD_VIOLATION' | 'DELEGATION_INVALID';

export type DenialRemediation = {
  readonly kind: 'CONTACT_ROLE';
  readonly messageKey: MessageKey;
  /** A role-mapping key from the resource's binding, else a role template key. */
  readonly roleKey: string;
};

/** The caller-facing part of a denial: envelope code, static text and remediation. */
export type SafeDenial =
  | {
      readonly code: 'NOT_FOUND';
      readonly messageKey: MessageKey;
      readonly message: string;
      /** For logs and the rejection audit only. */
      readonly reason: 'CONCEALED';
    }
  | {
      readonly code: DenialCode;
      readonly messageKey: MessageKey;
      readonly message: string;
      readonly remediation: DenialRemediation;
      readonly reason: 'DENIED';
    };

type DenialText = { readonly message: MessageKey; readonly remediation: MessageKey };

type ForbiddenReason =
  | 'NO_GRANT'
  | 'CONSTRAINT_NOT_MET'
  | 'NOT_IN_ROLE_MAPPING'
  | 'ROLE_MAPPING_UNMAPPED'
  | 'PRINCIPAL_TYPE_NOT_PERMITTED'
  | 'AGENT_CONTROLLED_ACTION'
  | 'PRINCIPAL_INACTIVE'
  | 'TENANT_NOT_ACTIVE'
  | 'CONTINUATION_INVALID';

type DelegationReason =
  | 'DELEGATION_EXPIRED'
  | 'DELEGATION_REVOKED'
  | 'DELEGATION_OUT_OF_SCOPE'
  | 'DELEGATOR_LACKS_PERMISSION';

const FORBIDDEN_TEXTS: Readonly<Record<ForbiddenReason, DenialText>> = {
  NO_GRANT: { message: 'pos.authz.noGrant', remediation: 'pos.authz.noGrantRemediation' },
  CONSTRAINT_NOT_MET: {
    message: 'pos.authz.constraintNotMet',
    remediation: 'pos.authz.constraintNotMetRemediation',
  },
  NOT_IN_ROLE_MAPPING: {
    message: 'pos.authz.notInRoleMapping',
    remediation: 'pos.authz.notInRoleMappingRemediation',
  },
  ROLE_MAPPING_UNMAPPED: {
    message: 'pos.authz.roleMappingUnmapped',
    remediation: 'pos.authz.roleMappingUnmappedRemediation',
  },
  PRINCIPAL_TYPE_NOT_PERMITTED: {
    message: 'pos.authz.principalTypeNotPermitted',
    remediation: 'pos.authz.principalTypeNotPermittedRemediation',
  },
  AGENT_CONTROLLED_ACTION: {
    message: 'pos.authz.agentControlledAction',
    remediation: 'pos.authz.agentControlledActionRemediation',
  },
  PRINCIPAL_INACTIVE: {
    message: 'pos.authz.principalInactive',
    remediation: 'pos.authz.principalInactiveRemediation',
  },
  TENANT_NOT_ACTIVE: {
    message: 'pos.authz.tenantNotActive',
    remediation: 'pos.authz.tenantNotActiveRemediation',
  },
  CONTINUATION_INVALID: {
    message: 'pos.authz.continuationInvalid',
    remediation: 'pos.authz.continuationInvalidRemediation',
  },
};

const DELEGATION_TEXTS: Readonly<Record<DelegationReason, DenialText>> = {
  DELEGATION_EXPIRED: {
    message: 'pos.authz.delegationExpired',
    remediation: 'pos.authz.delegationExpiredRemediation',
  },
  DELEGATION_REVOKED: {
    message: 'pos.authz.delegationRevoked',
    remediation: 'pos.authz.delegationRevokedRemediation',
  },
  DELEGATION_OUT_OF_SCOPE: {
    message: 'pos.authz.delegationOutOfScope',
    remediation: 'pos.authz.delegationOutOfScopeRemediation',
  },
  DELEGATOR_LACKS_PERMISSION: {
    message: 'pos.authz.delegatorLacksPermission',
    remediation: 'pos.authz.delegatorLacksPermissionRemediation',
  },
};

/** SoD texts describe only the caller's own relationship to the item (S03-DR-050). */
const SOD_TEXTS: Readonly<Record<SodRuleKey, DenialText>> = {
  REQUESTER_SELF_APPROVAL: {
    message: 'pos.authz.sodRequesterSelfApproval',
    remediation: 'pos.authz.sodRequesterSelfApprovalRemediation',
  },
  PERFORMER_SOLE_APPROVER: {
    message: 'pos.authz.sodPerformerSoleApprover',
    remediation: 'pos.authz.sodPerformerSoleApproverRemediation',
  },
  AUTHOR_SELF_PUBLISH: {
    message: 'pos.authz.sodAuthorSelfPublish',
    remediation: 'pos.authz.sodAuthorSelfPublishRemediation',
  },
  GROUP_PROXY_WITHOUT_GRANT: {
    message: 'pos.authz.sodGroupProxyWithoutGrant',
    remediation: 'pos.authz.sodGroupProxyWithoutGrantRemediation',
  },
  DISTINCT_APPROVERS: {
    message: 'pos.authz.sodDistinctApprovers',
    remediation: 'pos.authz.sodDistinctApproversRemediation',
  },
  WAIVER_SELF_DECISION: {
    message: 'pos.authz.sodWaiverSelfDecision',
    remediation: 'pos.authz.sodWaiverSelfDecisionRemediation',
  },
  MIGRATION_SELF_APPROVAL: {
    message: 'pos.authz.sodMigrationSelfApproval',
    remediation: 'pos.authz.sodMigrationSelfApprovalRemediation',
  },
  CHANGE_DISPOSITION_SELF_REVIEW: {
    message: 'pos.authz.sodChangeDispositionSelfReview',
    remediation: 'pos.authz.sodChangeDispositionSelfReviewRemediation',
  },
  ADMIN_SELF_GRANT_CONTROLLED: {
    message: 'pos.authz.sodAdminSelfGrantControlled',
    remediation: 'pos.authz.sodAdminSelfGrantControlledRemediation',
  },
  DESTRUCTIVE_ACTION_SELF_CONFIRM: {
    message: 'pos.authz.sodDestructiveActionSelfConfirm',
    remediation: 'pos.authz.sodDestructiveActionSelfConfirmRemediation',
  },
};

/** For a denial without a recognized reason, e.g. from another `AuthorizationService`. */
const GENERIC_TEXT: DenialText = {
  message: 'pos.authz.denied',
  remediation: 'pos.authz.deniedRemediation',
};

const REASON_TEXTS: ReadonlyMap<string, DenialText> = new Map<string, DenialText>([
  ...Object.entries(FORBIDDEN_TEXTS),
  ...Object.entries(DELEGATION_TEXTS),
  ...SOD_RULE_KEYS.map((rule): [string, DenialText] => [`SOD_${rule}`, SOD_TEXTS[rule]]),
]);

/** Denials only an administrator can resolve: the remediation names `ORG_ADMIN`. */
const ADMINISTRATIVE: ReadonlySet<string> = new Set<AuthzReason>([
  'ROLE_MAPPING_UNMAPPED',
  'PRINCIPAL_INACTIVE',
  'TENANT_NOT_ACTIVE',
  'SOD_ADMIN_SELF_GRANT_CONTROLLED',
]);

const ADMINISTRATOR: RoleTemplateKey = 'ORG_ADMIN';

/**
 * The least-privileged template granting a permission: templates granting it unconstrained
 * first, then the one with the fewest grants; ties keep catalog order.
 */
const TEMPLATE_FOR: ReadonlyMap<string, RoleTemplateKey> = (() => {
  const best = new Map<string, { template: RoleTemplateKey; rank: readonly [number, number] }>();
  for (const template of ROLE_TEMPLATE_KEYS) {
    const grants = DEFAULT_ROLE_TEMPLATES[template];
    for (const grant of grants) {
      const rank = [grant.constraint === 'ANY' ? 0 : 1, grants.length] as const;
      const known = best.get(grant.key);
      if (
        known === undefined ||
        rank[0] < known.rank[0] ||
        (rank[0] === known.rank[0] && rank[1] < known.rank[1])
      ) {
        best.set(grant.key, { template, rank });
      }
    }
  }
  return new Map([...best].map(([key, { template }]) => [key, template]));
})();

/** The template a caller is pointed to for a permission; `ORG_ADMIN` when none grants it. */
export function templateGranting(permission: PermissionKey): RoleTemplateKey {
  return TEMPLATE_FOR.get(permission) ?? ADMINISTRATOR;
}

function textOf(decision: AuthzDecision): { readonly reason: string; readonly text: DenialText } {
  for (const reason of decision.reasons) {
    const text = REASON_TEXTS.get(reason);
    if (text !== undefined) return { reason, text };
  }
  return { reason: '', text: GENERIC_TEXT };
}

/**
 * Whom the caller should contact (S03 design §6.3): an administrator for denials only they can
 * resolve, else the role mapping the resource binds the permission to, else a template.
 */
function roleKeyOf(reason: string, permission: PermissionKey, facts: AuthzFacts | undefined) {
  if (ADMINISTRATIVE.has(reason)) return ADMINISTRATOR;
  const binding = facts === undefined ? undefined : bindingOf(permission, facts);
  const mappingKey = binding === undefined ? null : mappingKeyOf(binding);
  return mappingKey ?? templateGranting(permission);
}

export type DenialInput = {
  /** A decision with `allowed: false`. */
  readonly decision: AuthzDecision;
  readonly permission: PermissionKey;
  readonly facts?: AuthzFacts | undefined;
};

/** The text and remediation of a denial the caller may learn about. */
export function explainDenial(input: DenialInput): {
  readonly code: DenialCode;
  readonly messageKey: MessageKey;
  readonly message: string;
  readonly remediation: DenialRemediation;
} {
  const { decision, permission, facts } = input;
  if (decision.allowed) throw new RangeError('only a denial can be explained');
  const { reason, text } = textOf(decision);
  return {
    code: decision.code ?? 'FORBIDDEN',
    messageKey: text.message,
    message: MESSAGES_EN[text.message],
    remediation: {
      kind: 'CONTACT_ROLE',
      messageKey: text.remediation,
      roleKey: roleKeyOf(reason, permission, facts),
    },
  };
}

const NOT_FOUND_KEY: MessageKey = ERROR_CATALOG.NOT_FOUND.messageKey;

/**
 * Shapes a denial for the caller: `NOT_FOUND` with exactly the body of a missing resource when
 * `visible` is false (see {@link visibilityOf}), else {@link explainDenial}.
 */
export function shapeDenial(input: DenialInput & { readonly visible: boolean }): SafeDenial {
  if (input.decision.allowed) throw new RangeError('only a denial can be shaped');
  if (!input.visible) {
    return {
      code: 'NOT_FOUND',
      messageKey: NOT_FOUND_KEY,
      message: MESSAGES_EN[NOT_FOUND_KEY],
      reason: 'CONCEALED',
    };
  }
  return { ...explainDenial(input), reason: 'DENIED' };
}
