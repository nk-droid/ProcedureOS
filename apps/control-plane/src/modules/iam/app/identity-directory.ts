import type { Clock, Instant, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { z } from 'zod';
import type { GroupMembershipView, PrincipalStanding } from '../domain/evaluator/evaluate.js';
import {
  insertDirectoryEntry,
  readDirectoryEntry,
  writeGroupMemberships,
} from '../infra/directory-repository.js';
import type { StoredDirectoryEntry } from '../infra/directory-repository.js';

/** Group-cache ages (S03 design §5.3, T03-015): controlled, other, and stale tolerance. */
export const GROUP_FRESHNESS_SECONDS = { controlled: 60, other: 900, staleTolerance: 3_600 };

/** `tenant_users.group_memberships` keeps at most this many group IDs (S03 design §3.4). */
export const MAX_CACHED_GROUPS = 2_000;

/** The group memberships a controlled evaluation needs cannot be confirmed (S03-DR-025). */
export class GroupsUnavailableError extends Error {
  constructor(options?: { readonly cause?: unknown }) {
    super('group memberships are stale and could not be refreshed', options);
    this.name = 'GroupsUnavailableError';
  }
}

/** An account as Atlassian describes it (S15 `IDENTITY_LOOKUP`). */
export type AccountProfile = {
  readonly accountType: PrincipalStanding['accountType'];
  readonly active: boolean;
  /** Only user-mode lookups carry names: app-mode identity data is never displayed (S15 §5.1). */
  readonly displayName?: string;
};

/** A user's groups by stable ID (S03-DR-024); `truncated` when Atlassian listed more. */
export type GroupListing = { readonly groupIds: readonly string[]; readonly truncated: boolean };

/**
 * Where the directory learns about accounts: the S15 gateway (T03-015). Both lookups throw when
 * Atlassian cannot answer.
 */
export type DirectorySource = {
  /** The account, or `null` when Atlassian does not know it. */
  profileOf(ctx: TrustedContext, accountId: string): Promise<AccountProfile | null>;
  groupsOf(ctx: TrustedContext, accountId: string): Promise<GroupListing>;
};

/** How the directory keeps itself current: a source, and where the cache is written. */
export type DirectorySync = {
  readonly source: DirectorySource;
  /**
   * Writes run in their own short transaction: the caller's may be read-only (non-controlled
   * checks, queries) or roll back (a denied command), and the cache outlives both.
   */
  readonly db: Pick<Database, 'withTenantTx'>;
};

export type DirectoryEntry = {
  readonly standing: PrincipalStanding;
  /** The cached memberships, `null` before the first sync. */
  readonly groups: GroupMembershipView | null;
};

export type FreshnessClass = 'controlled' | 'other';

/**
 * One evaluation's need for groups, for `pos_authz_group_refresh_total` and
 * `pos_authz_group_cache_age_seconds`. `cached`: young enough, nothing refreshed; `ok`: refreshed;
 * `stale_used`: the refresh failed and a cache within the stale tolerance served; `failed`: no
 * groups could be confirmed.
 */
export type GroupLookupEvent = {
  readonly freshnessClass: FreshnessClass;
  /** Age of the cache the lookup found; `null` when there was none. */
  readonly cacheAgeSeconds: number | null;
  readonly outcome: 'cached' | 'ok' | 'stale_used' | 'failed';
};

const STATUSES: readonly PrincipalStanding['status'][] = ['ACTIVE', 'INACTIVE', 'UNKNOWN'];
const ACCOUNT_TYPES: readonly PrincipalStanding['accountType'][] = [
  'atlassian',
  'customer',
  'app',
  'unknown',
];

const GroupMembershipsCache = z.object({
  groupIds: z.array(z.string().min(1).max(256)).max(MAX_CACHED_GROUPS),
  syncedAt: z.iso.datetime({ offset: false }),
  truncated: z.boolean(),
  source: z.literal('GATEWAY'),
});

function pick<T extends string>(values: readonly T[], value: string, fallback: T): T {
  return (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** An unreadable cache counts as no cache; an unknown status or type denies. */
function entryOf(row: StoredDirectoryEntry): DirectoryEntry {
  const cache = GroupMembershipsCache.safeParse(row.groupMemberships);
  return {
    standing: {
      status: pick(STATUSES, row.status, 'UNKNOWN'),
      accountType: pick(ACCOUNT_TYPES, row.accountType, 'unknown'),
    },
    groups: cache.success
      ? { groupIds: new Set(cache.data.groupIds), syncedAt: cache.data.syncedAt as Instant }
      : null,
  };
}

/**
 * The account's directory entry as cached, without any lookup: `null` when the directory has not
 * met the account. For facts that may be stale, such as R1's recorded-only SoD checks.
 */
export async function cachedDirectoryEntry(
  tx: Tx,
  tenantId: TenantId,
  accountId: string,
): Promise<DirectoryEntry | null> {
  const row = await readDirectoryEntry(tx, tenantId, accountId);
  return row === null ? null : entryOf(row);
}

export type IdentityDirectoryOptions = {
  readonly clock: Clock;
  /** Without it the directory only reads: no JIT accounts, and stale groups stay stale. */
  readonly sync?: DirectorySync;
  readonly onGroupLookup?: (event: GroupLookupEvent) => void;
};

/**
 * Who the acting account is in the tenant (`tenant_users`, S03-DR-022..026): status, account type
 * and cached groups. With a {@link DirectorySync} an account is added on its first verified
 * request (JIT) and groups older than their freshness class are refreshed, one lookup at a time
 * per tenant and account in this process.
 */
export class IdentityDirectory {
  readonly #clock: Clock;
  readonly #sync: DirectorySync | undefined;
  readonly #onGroupLookup: ((event: GroupLookupEvent) => void) | undefined;
  /** In-flight lookups by tenant and account (single flight). */
  readonly #admissions = new Map<string, Promise<DirectoryEntry | null>>();
  readonly #refreshes = new Map<string, Promise<GroupMembershipView>>();

  constructor(options: IdentityDirectoryOptions) {
    this.#clock = options.clock;
    this.#sync = options.sync;
    this.#onGroupLookup = options.onGroupLookup;
  }

  /**
   * The account's directory entry. An account the directory has not met is added from Atlassian
   * (JIT, S03-DR-022) when a source is configured; `null` when it is not, or Atlassian does not
   * know the account. Throws when Atlassian cannot answer: the caller fails closed as
   * `DEPENDENCY_UNAVAILABLE`.
   */
  async lookup(tx: Tx, ctx: TrustedContext, accountId: string): Promise<DirectoryEntry | null> {
    const row = await readDirectoryEntry(tx, ctx.tenantId, accountId);
    if (row !== null) return entryOf(row);
    const sync = this.#sync;
    if (sync === undefined) return null;
    return once(this.#admissions, keyOf(ctx, accountId), () => this.#admit(sync, ctx, accountId));
  }

  /**
   * Groups fresh enough for the evaluation: the cache when young enough, else a refresh. When no
   * refresh succeeds a controlled evaluation fails ({@link GroupsUnavailableError}); any other uses
   * a cache within the stale tolerance, or no groups at all (S03-DR-025).
   */
  async groupsFor(
    ctx: TrustedContext,
    accountId: string,
    cached: GroupMembershipView | null,
    controlled: boolean,
  ): Promise<{ readonly view: GroupMembershipView; readonly refreshed: boolean }> {
    const now = this.#clock.now();
    const age = cached === null ? null : (Date.parse(now) - Date.parse(cached.syncedAt)) / 1000;
    const freshnessClass: FreshnessClass = controlled ? 'controlled' : 'other';
    const report = (outcome: GroupLookupEvent['outcome']): void => {
      this.#onGroupLookup?.({ freshnessClass, cacheAgeSeconds: age, outcome });
    };
    const maxAge = controlled ? GROUP_FRESHNESS_SECONDS.controlled : GROUP_FRESHNESS_SECONDS.other;
    if (cached !== null && age !== null && age <= maxAge) {
      report('cached');
      return { view: cached, refreshed: false };
    }

    let failure: unknown;
    const sync = this.#sync;
    if (sync !== undefined) {
      try {
        const view = await once(this.#refreshes, keyOf(ctx, accountId), () =>
          this.#refresh(sync, ctx, accountId),
        );
        report('ok');
        return { view, refreshed: true };
      } catch (error) {
        failure = error;
      }
    }
    if (controlled) {
      report('failed');
      throw new GroupsUnavailableError(failure === undefined ? undefined : { cause: failure });
    }
    if (cached !== null && age !== null && age <= GROUP_FRESHNESS_SECONDS.staleTolerance) {
      report('stale_used');
      return { view: cached, refreshed: false };
    }
    report('failed');
    return { view: { groupIds: new Set(), syncedAt: now }, refreshed: false };
  }

  async #admit(
    sync: DirectorySync,
    ctx: TrustedContext,
    accountId: string,
  ): Promise<DirectoryEntry | null> {
    const profile = await sync.source.profileOf(ctx, accountId);
    if (profile === null) return null;
    // Re-read in the same transaction: a row another process added first wins.
    const row = await sync.db.withTenantTx(ctx, {}, async (tx) => {
      await insertDirectoryEntry(tx, ctx.tenantId, {
        accountId,
        accountType: profile.accountType,
        status: profile.active ? 'ACTIVE' : 'INACTIVE',
        displayName: profile.displayName ?? null,
      });
      return readDirectoryEntry(tx, ctx.tenantId, accountId);
    });
    return row === null ? null : entryOf(row);
  }

  async #refresh(
    sync: DirectorySync,
    ctx: TrustedContext,
    accountId: string,
  ): Promise<GroupMembershipView> {
    // The lookup's start: the memberships are at least this current.
    const syncedAt = this.#clock.now();
    const listing = await sync.source.groupsOf(ctx, accountId);
    const unique = [...new Set(listing.groupIds)];
    const groupIds = unique.slice(0, MAX_CACHED_GROUPS);
    await sync.db.withTenantTx(ctx, {}, (tx) =>
      writeGroupMemberships(tx, ctx.tenantId, accountId, {
        groupIds,
        syncedAt,
        // A truncated list never proves absence from a group (S03-DR-025).
        truncated: listing.truncated || unique.length > MAX_CACHED_GROUPS,
        source: 'GATEWAY',
      }),
    );
    return { groupIds: new Set(groupIds), syncedAt };
  }
}

const keyOf = (ctx: TrustedContext, accountId: string): string => `${ctx.tenantId}|${accountId}`;

/** Joins the lookup already running for `key`, or starts one. */
function once<T>(running: Map<string, Promise<T>>, key: string, start: () => Promise<T>) {
  const pending = running.get(key);
  if (pending !== undefined) return pending;
  const started = start().finally(() => {
    running.delete(key);
  });
  running.set(key, started);
  return started;
}
