import type { TrustedContext } from '@procedureos/contracts';
import type { CommandDefinition } from './define-command.js';

export type PrincipalPolicyViolation =
  'CONTROLLED_REQUIRES_USER' | 'PRINCIPAL_NOT_ALLOWED' | 'SURFACE_NOT_ALLOWED';

/**
 * Principal and surface policy (S02-DR-015, S00 §7.4): a controlled decision is made by a `USER`
 * only; otherwise the principal type and, when declared, the surface must be allowed.
 */
export function principalPolicyViolation(
  policy: Pick<CommandDefinition, 'allowedPrincipals' | 'allowedSurfaces' | 'controlled'>,
  ctx: Pick<TrustedContext, 'principal' | 'surface'>,
): PrincipalPolicyViolation | null {
  if (policy.controlled && ctx.principal.type !== 'USER') return 'CONTROLLED_REQUIRES_USER';
  if (!policy.allowedPrincipals.includes(ctx.principal.type)) return 'PRINCIPAL_NOT_ALLOWED';
  if (policy.allowedSurfaces !== undefined && !policy.allowedSurfaces.includes(ctx.surface)) {
    return 'SURFACE_NOT_ALLOWED';
  }
  return null;
}
