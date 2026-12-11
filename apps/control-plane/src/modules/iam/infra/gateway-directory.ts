import { setTimeout as delay } from 'node:timers/promises';
import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant, Principal, TrustedContext } from '@procedureos/contracts';
import type { AccountProfile, DirectorySource, GroupListing } from '../app/identity-directory.js';

/** The Jira client methods the directory uses, bound to one gateway call. */
export type DirectoryJiraClient = Pick<JiraClient, 'getUsers' | 'getUserGroups'>;
export type DirectoryJiraClients = (call: GatewayCall) => DirectoryJiraClient;

/**
 * Total time one directory lookup may take, the rate-limit retry included: it runs inside
 * `authorize`, which the kernel gives 2 s (S02-DR-019).
 */
export const DIRECTORY_LOOKUP_BUDGET_MS = 1_500;
/** A `Retry-After` up to this long is waited out once; a longer one fails the lookup (T03-015). */
export const RATE_LIMIT_RETRY_BUDGET_MS = 1_000;

/**
 * Who the directory's lookups run as. The gateway policy lets `IDENTITY_LOOKUP` run as the app only
 * for app and job principals, with identity metadata only (S15 design §5.1), so the directory looks
 * accounts up as its own reconciliation principal rather than as the person being authorized: the
 * answer then does not depend on that person's right to browse users and groups. [VERIFY: SPK-03]
 */
const DIRECTORY_PRINCIPAL: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };

/**
 * The directory's gateway call for the request `ctx` serves: same tenant, site and correlation,
 * as the app. The `SCHEDULED` surface gives the call the gateway's job profile, a single attempt
 * per call, so the one rate-limit retry here is the only one.
 */
export function directoryCall(ctx: TrustedContext, deadlineAt: Instant): GatewayCall {
  return {
    ctx: {
      ...ctx,
      principal: DIRECTORY_PRINCIPAL,
      surface: 'SCHEDULED',
      tokens: { user: false, app: ctx.tokens.app },
    },
    operationClass: 'IDENTITY_LOOKUP',
    as: 'APP',
    deadlineAt,
  };
}

/** How long a rate-limited lookup is asked to wait, or `undefined` for any other failure. */
function rateLimitWaitMs(error: unknown): number | undefined {
  if (!(error instanceof GatewayError) || error.code !== 'RATE_LIMITED') return undefined;
  return error.detail.retryAfterMs ?? (error.retryAfterSeconds ?? 1) * 1_000;
}

export type GatewayDirectorySourceOptions = {
  readonly jira: DirectoryJiraClients;
  readonly clock: Clock;
  readonly budgetMs?: number;
  /** Waits out a `Retry-After`; injected by tests. */
  readonly sleep?: (ms: number) => Promise<void>;
};

/**
 * The identity directory's view of Atlassian (T03-015, S03-DR-022/025): accounts and their groups
 * through the S15 gateway's Jira client, operation class `IDENTITY_LOOKUP`. A rate-limited lookup
 * is retried once when its `Retry-After` fits {@link RATE_LIMIT_RETRY_BUDGET_MS} and the budget;
 * every other failure is the caller's to handle (S03-DR-025 failure semantics).
 */
export class GatewayDirectorySource implements DirectorySource {
  readonly #jira: DirectoryJiraClients;
  readonly #clock: Clock;
  readonly #budgetMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(options: GatewayDirectorySourceOptions) {
    this.#jira = options.jira;
    this.#clock = options.clock;
    this.#budgetMs = options.budgetMs ?? DIRECTORY_LOOKUP_BUDGET_MS;
    this.#sleep = options.sleep ?? ((ms) => delay(ms));
  }

  async profileOf(ctx: TrustedContext, accountId: string): Promise<AccountProfile | null> {
    const { users } = await this.#lookup(ctx, (client) => client.getUsers([accountId]));
    const user = users.find((u) => u.accountId === accountId);
    if (user === undefined) return null;
    return {
      accountType: user.accountType,
      active: user.active,
      ...(user.displayName === undefined ? {} : { displayName: user.displayName }),
    };
  }

  async groupsOf(ctx: TrustedContext, accountId: string): Promise<GroupListing> {
    const { groups, truncated } = await this.#lookup(ctx, (client) =>
      client.getUserGroups(accountId),
    );
    return { groupIds: groups.map((group) => group.groupId), truncated };
  }

  async #lookup<T>(ctx: TrustedContext, run: (client: DirectoryJiraClient) => Promise<T>) {
    const deadlineMs = this.#nowMs() + this.#budgetMs;
    const attempt = (): Promise<T> =>
      run(this.#jira(directoryCall(ctx, formatInstant(new Date(deadlineMs)))));
    try {
      return await attempt();
    } catch (error) {
      const waitMs = rateLimitWaitMs(error);
      if (
        waitMs === undefined ||
        waitMs > RATE_LIMIT_RETRY_BUDGET_MS ||
        this.#nowMs() + waitMs >= deadlineMs
      ) {
        throw error;
      }
      await this.#sleep(waitMs);
      return attempt();
    }
  }

  #nowMs(): number {
    return Date.parse(this.#clock.now());
  }
}
