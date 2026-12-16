import type {
  PublicationGatePolicy,
  ReviewPolicy,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';

/** The tenant's default review and gate policies that procedure overrides may only strengthen. */
export type PolicyDefaults = {
  readonly review: ReviewPolicy;
  readonly gates: PublicationGatePolicy;
};

export type TenantPolicyDefaults = {
  get(tx: Tx, ctx: TrustedContext): Promise<PolicyDefaults>;
};
