import type { TrustedContext } from '@procedureos/contracts';
import { DomainRejection, fieldError } from '@procedureos/kernel';

/**
 * Principal policy of the controlled procedure commands (S09-DR-091, INV-04, T09-015). Submit,
 * review, publish, suspend, reinstate, retire and the change-review decisions are business
 * decisions only a person makes: the kernel already limits them to `USER` principals, and the
 * handlers repeat the check so a mis-registered command cannot let an agent, app or job decide.
 * The refusal is `FORBIDDEN`; the command bus audits it as a rejection.
 */
export const CONTROLLED_PROCEDURE_COMMANDS = [
  'submitProcedureForReview',
  'withdrawProcedureSubmission',
  'reviewProcedureVersion',
  'publishProcedureVersion',
  'suspendProcedureVersion',
  'reinstateProcedureVersion',
  'retireProcedureVersion',
] as const;

export function isUserPrincipal(
  ctx: Pick<TrustedContext, 'principal'>,
): ctx is Pick<TrustedContext, 'principal'> & { principal: { type: 'USER'; accountId: string } } {
  return ctx.principal.type === 'USER';
}

/** The account of the acting person; throws `FORBIDDEN` for any principal that is not a user. */
export function requireUserPrincipal(ctx: Pick<TrustedContext, 'principal'>): string {
  if (!isUserPrincipal(ctx)) {
    throw new DomainRejection('FORBIDDEN', {
      fieldErrors: [fieldError(['principal'], 'CUSTOM:CONTROLLED_REQUIRES_USER')],
      reason: 'CONTROLLED_REQUIRES_USER',
    });
  }
  return ctx.principal.accountId;
}
