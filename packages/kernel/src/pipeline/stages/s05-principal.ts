import type { TrustedContext } from '@procedureos/contracts';
import type { CommandDefinition } from '../define-command.js';
import { principalPolicyViolation } from '../principal-policy.js';
import { StageRejection } from '../rejection.js';

/** S5 (S02-DR-015): `FORBIDDEN` before authorization (S03) is consulted. */
export function checkPrincipalPolicy(
  definition: Pick<CommandDefinition, 'allowedPrincipals' | 'allowedSurfaces' | 'controlled'>,
  ctx: Pick<TrustedContext, 'principal' | 'surface'>,
): void {
  const violation = principalPolicyViolation(definition, ctx);
  if (violation !== null) throw new StageRejection('S5', 'FORBIDDEN', { reason: violation });
}
