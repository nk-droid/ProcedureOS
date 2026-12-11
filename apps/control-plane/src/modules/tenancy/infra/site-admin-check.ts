import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import { formatInstant } from '@procedureos/contracts';
import type { Clock, TrustedContext } from '@procedureos/contracts';
import { SiteAdminCheckUnavailableError } from '../app/commands/claim-tenant-administration.js';
import type { SiteAdminCheck } from '../app/commands/claim-tenant-administration.js';

/** The Jira client method the claim uses, bound to one call. */
export type SiteAdminJiraClients = (call: GatewayCall) => Pick<JiraClient, 'isSiteOrProductAdmin'>;

/** Time the check may take inside the claim's transaction (commands have 5 s statements). */
export const SITE_ADMIN_CHECK_BUDGET_MS = 2_000;

export type GatewaySiteAdminCheckOptions = {
  readonly jira: SiteAdminJiraClients;
  readonly clock: Clock;
  readonly budgetMs?: number;
};

/**
 * The bootstrap claim's administrator check (S03-DR-028) through the S15 gateway: Jira's global
 * permissions of the calling user, asked as that user (`IDENTITY_LOOKUP`, never as the app, whose
 * permissions say nothing about the caller) [VERIFY: SPK-03 Q07]. It needs the invocation's user
 * token, which Forge sends only when the remote endpoint enables `appUserToken`; without one the
 * gateway refuses the call before any I/O (`NO_USER_TOKEN`).
 */
export class GatewaySiteAdminCheck implements SiteAdminCheck {
  readonly #jira: SiteAdminJiraClients;
  readonly #clock: Clock;
  readonly #budgetMs: number;

  constructor(options: GatewaySiteAdminCheckOptions) {
    this.#jira = options.jira;
    this.#clock = options.clock;
    this.#budgetMs = options.budgetMs ?? SITE_ADMIN_CHECK_BUDGET_MS;
  }

  async isSiteOrProductAdmin(ctx: TrustedContext): Promise<boolean> {
    const deadlineAt = formatInstant(new Date(Date.parse(this.#clock.now()) + this.#budgetMs));
    try {
      const { admin } = await this.#jira({
        ctx,
        operationClass: 'IDENTITY_LOOKUP',
        as: 'USER',
        deadlineAt,
      }).isSiteOrProductAdmin();
      return admin;
    } catch (error) {
      const noToken =
        error instanceof GatewayError && error.detail.policyReason === 'NO_USER_TOKEN';
      throw new SiteAdminCheckUnavailableError(
        noToken ? 'NO_USER_TOKEN' : 'ATLASSIAN_UNAVAILABLE',
        {
          cause: error,
        },
      );
    }
  }
}
