import type {
  AuthorizationScope,
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  PermissionKey,
  ResourceRef,
  TrustedContext,
} from '@procedureos/contracts';
import { StageRejection } from '@procedureos/kernel';
import { shapeDenial, visibilityOf } from '../domain/safe-denial.js';
import type { SafeDenial } from '../domain/safe-denial.js';

export type DeniedCheck = {
  /** The denial to shape. */
  readonly decision: AuthzDecision;
  readonly permission: PermissionKey;
  readonly resource: ResourceRef;
  readonly facts?: AuthzFacts | undefined;
};

/**
 * Whether the caller may learn that `resource` exists (S03 design §6.3): its kind's read
 * permission, evaluated as a non-controlled check; a kind without a read mapping is invisible and
 * a `TENANT` is visible only as the caller's own tenant.
 */
export async function isVisible(
  authz: Pick<AuthorizationService, 'authorize'>,
  ctx: TrustedContext,
  resource: ResourceRef,
  facts: AuthzFacts | undefined,
  scope?: AuthorizationScope,
): Promise<boolean> {
  const visibility = visibilityOf(resource.kind);
  if (visibility.kind === 'NEVER') return false;
  if (visibility.kind === 'TENANT_MEMBER') return resource.id === ctx.tenantId;
  const read = await authz.authorize(
    ctx,
    visibility.permission,
    resource,
    facts,
    scope === undefined ? undefined : { tx: scope.tx, controlled: false },
  );
  return read.allowed;
}

/**
 * Safe denial for module queries and handlers that authorize a record themselves (IAM-009): the
 * read check, then `NOT_FOUND` or the static text and `CONTACT_ROLE` remediation. Pass the
 * caller's transaction as `scope` inside one.
 */
export async function shapeDenialFor(
  authz: Pick<AuthorizationService, 'authorize'>,
  ctx: TrustedContext,
  check: DeniedCheck,
  scope?: AuthorizationScope,
): Promise<SafeDenial> {
  const visible = await isVisible(authz, ctx, check.resource, check.facts, scope);
  return shapeDenial({
    decision: check.decision,
    permission: check.permission,
    facts: check.facts,
    visible,
  });
}

/** The shaped denial as the refusal the HTTP layer renders; reason codes go to the audit only. */
export function denialRejection(denial: SafeDenial, decision: AuthzDecision): StageRejection {
  return new StageRejection('S9', denial.code, {
    messageKey: denial.messageKey,
    ...(denial.code === 'NOT_FOUND' ? {} : { remediation: denial.remediation }),
    reason: denial.reason,
    authz: {
      policyVersionId: decision.policyVersionId,
      evaluatedPrincipal: decision.evaluatedPrincipal,
      ...(decision.viaDelegationId === undefined
        ? {}
        : { viaDelegationId: decision.viaDelegationId }),
      reasons: [...decision.reasons],
    },
  });
}
