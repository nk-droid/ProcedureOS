import type { Instant, TrustedContext, Tx } from '@procedureos/contracts';

/** The slice of S03 authorization (IF-09) the lifecycle needs beyond command permissions. */
export type SodDecision = { readonly allowed: boolean; readonly reasonKey?: string };

export type AuthorizationPort = {
  evaluateSod(
    ctx: TrustedContext,
    req: { rule: string; actor: string; subject: Readonly<Record<string, unknown>> },
  ): Promise<SodDecision>;
  hasRoleMapping(
    ctx: TrustedContext,
    accountId: string,
    roleKey: string,
    at: Instant,
    tx: Tx,
  ): Promise<boolean>;
};
