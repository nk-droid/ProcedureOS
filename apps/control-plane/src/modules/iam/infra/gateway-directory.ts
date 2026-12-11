import { setTimeout as delay } from 'node:timers/promises';
import { GatewayError } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import { formatInstant } from '@procedureos/contracts';
import type { Clock, Instant, Principal, TrustedContext } from '@procedureos/contracts';
import type { AccountProfile, DirectorySource, GroupListing } from '../app/identity-directory.js';
import type { PrincipalSearchSource } from '../app/queries/search-principals.js';
import { MAX_GROUP_MEMBERS } from '../app/role-mapping-resolver.js';
import type { GroupMemberList, GroupMemberSource } from '../app/role-mapping-resolver.js';

/** The Jira client methods the directory and role-mapping expansion use, bound to one call. */
export type DirectoryJiraClient = Pick<JiraClient, 'getUsers' | 'getUserGroups' | 'groupMembers'>;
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

/** Total time one group's member listing may take, its pages included (queries have 8 s). */
export const GROUP_EXPANSION_BUDGET_MS = 5_000;

/**
 * The gateway call that lists a group's members for `ctx`: as the caller when a person asks (an
 * administrator's preview, with names their Atlassian permissions allow), as the app with
 * identity metadata only for app and job principals (S15 design §5.1). Never as the app on a
 * person's behalf: what they see of a group is what Atlassian lets them see.
 */
export function expansionCall(ctx: TrustedContext, deadlineAt: Instant): GatewayCall {
  const person = ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER';
  return { ctx, operationClass: 'IDENTITY_LOOKUP', as: person ? 'USER' : 'APP', deadlineAt };
}

export type GatewayGroupMemberSourceOptions = {
  readonly jira: DirectoryJiraClients;
  readonly clock: Clock;
  readonly budgetMs?: number;
};

/**
 * Role-mapping group expansion (S03 design §5.6) through the S15 gateway's `groupMembers`: active
 * members by stable group ID, at most {@link MAX_GROUP_MEMBERS}, `truncated` beyond.
 */
export class GatewayGroupMemberSource implements GroupMemberSource {
  readonly #jira: DirectoryJiraClients;
  readonly #clock: Clock;
  readonly #budgetMs: number;

  constructor(options: GatewayGroupMemberSourceOptions) {
    this.#jira = options.jira;
    this.#clock = options.clock;
    this.#budgetMs = options.budgetMs ?? GROUP_EXPANSION_BUDGET_MS;
  }

  async membersOf(ctx: TrustedContext, groupId: string): Promise<GroupMemberList> {
    const deadlineAt = formatInstant(new Date(Date.parse(this.#clock.now()) + this.#budgetMs));
    const page = await this.#jira(expansionCall(ctx, deadlineAt)).groupMembers(groupId, {
      maxResults: MAX_GROUP_MEMBERS,
    });
    return {
      members: page.items.map((user) => ({
        accountId: user.accountId,
        accountType: user.accountType,
        active: user.active,
        ...(user.displayName === undefined ? {} : { displayName: user.displayName }),
      })),
      truncated: page.truncated,
    };
  }
}

/** The Jira client methods `searchPrincipals` uses, bound to one call. */
export type PrincipalSearchJiraClients = (
  call: GatewayCall,
) => Pick<JiraClient, 'getUsers' | 'findGroups'>;

/** Every identity method S03 uses: the directory, role-mapping expansion and principal search. */
export type IdentityJiraClients = (
  call: GatewayCall,
) => DirectoryJiraClient & Pick<JiraClient, 'findGroups'>;

/** Time the Atlassian half of a principal search may take (queries have 8 s). */
export const PRINCIPAL_SEARCH_BUDGET_MS = 3_000;

export type GatewayPrincipalSearchOptions = {
  readonly jira: PrincipalSearchJiraClients;
  readonly clock: Clock;
  readonly budgetMs?: number;
};

/**
 * `searchPrincipals`' view of Atlassian (S03 design §4.6): group search and account lookups
 * through the S15 gateway as the calling user, `IDENTITY_LOOKUP`, so names are what Atlassian
 * lets that user see [VERIFY: SPK-03]. Needs the invocation's user token (`appUserToken`).
 */
export class GatewayPrincipalSearch implements PrincipalSearchSource {
  readonly #jira: PrincipalSearchJiraClients;
  readonly #clock: Clock;
  readonly #budgetMs: number;

  constructor(options: GatewayPrincipalSearchOptions) {
    this.#jira = options.jira;
    this.#clock = options.clock;
    this.#budgetMs = options.budgetMs ?? PRINCIPAL_SEARCH_BUDGET_MS;
  }

  async findGroups(ctx: TrustedContext, query: string, max: number) {
    const { groups } = await this.#client(ctx).findGroups({ query, max });
    return groups.map((group) => ({
      groupId: group.groupId,
      ...(group.name === undefined ? {} : { displayName: group.name }),
    }));
  }

  async findUser(ctx: TrustedContext, accountId: string) {
    const { users } = await this.#client(ctx).getUsers([accountId]);
    const user = users.find((u) => u.accountId === accountId);
    if (user === undefined) return null;
    return {
      accountId: user.accountId,
      accountType: user.accountType,
      active: user.active,
      ...(user.displayName === undefined ? {} : { displayName: user.displayName }),
    };
  }

  #client(ctx: TrustedContext) {
    const deadlineAt = formatInstant(new Date(Date.parse(this.#clock.now()) + this.#budgetMs));
    return this.#jira(expansionCall(ctx, deadlineAt));
  }
}
