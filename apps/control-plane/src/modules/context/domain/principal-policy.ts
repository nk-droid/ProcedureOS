import type { AccessContext, Principal, PrincipalType } from '@procedureos/contracts';

/** Who a snapshot is evaluated as (design §4.4 item 2). */
export type EvaluationPrincipal = {
  readonly accessContext: AccessContext;
  readonly principalKind: PrincipalType;
  readonly principalRef: string;
};

export type PrincipalDecision =
  | { readonly ok: true; readonly principal: EvaluationPrincipal }
  | { readonly ok: false; readonly detail: 'PRINCIPAL_NOT_PERMITTED' };

/**
 * The principal policy of an interactive resolution (S05-DR-120): a user, or an agent on a user's
 * behalf, is evaluated as `INVOKING_USER`, or `SANDBOX_USER` in the sandbox runtime. APP and
 * SYSTEM_JOB principals never resolve through this path; background refresh has its own.
 */
export function interactivePrincipal(principal: Principal, sandbox: boolean): PrincipalDecision {
  if (principal.type !== 'USER' && principal.type !== 'AGENT_ON_BEHALF_OF_USER') {
    return { ok: false, detail: 'PRINCIPAL_NOT_PERMITTED' };
  }
  return {
    ok: true,
    principal: {
      accessContext: sandbox ? 'SANDBOX_USER' : 'INVOKING_USER',
      principalKind: principal.type,
      principalRef: principal.accountId,
    },
  };
}
