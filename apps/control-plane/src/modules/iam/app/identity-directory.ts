import type { Clock, Instant, TenantId, Tx } from '@procedureos/contracts';
import { z } from 'zod';
import type { GroupMembershipView, PrincipalStanding } from '../domain/evaluator/evaluate.js';
import { readDirectoryEntry } from '../infra/directory-repository.js';

/** Group-cache ages (S03 design §5.3, T03-015): controlled, other, and stale tolerance. */
export const GROUP_FRESHNESS_SECONDS = { controlled: 60, other: 900, staleTolerance: 3_600 };

/** The group memberships a controlled evaluation needs cannot be confirmed (S03-DR-025). */
export class GroupsUnavailableError extends Error {
  constructor() {
    super('group memberships are stale and could not be refreshed');
    this.name = 'GroupsUnavailableError';
  }
}

/** Fetches a user's groups from Atlassian (S15 gateway, T03-015) and updates the cache. */
export type GroupSource = {
  refresh(tx: Tx, tenantId: TenantId, accountId: string): Promise<GroupMembershipView>;
};

export type DirectoryEntry = {
  readonly standing: PrincipalStanding;
  /** The cached memberships, `null` before the first sync. */
  readonly groups: GroupMembershipView | null;
};

const STATUSES: readonly PrincipalStanding['status'][] = ['ACTIVE', 'INACTIVE', 'UNKNOWN'];
const ACCOUNT_TYPES: readonly PrincipalStanding['accountType'][] = [
  'atlassian',
  'customer',
  'app',
  'unknown',
];

const GroupMembershipsCache = z.object({
  groupIds: z.array(z.string().min(1).max(256)).max(2_000),
  syncedAt: z.iso.datetime({ offset: false }),
  truncated: z.boolean(),
  source: z.literal('GATEWAY'),
});

function pick<T extends string>(values: readonly T[], value: string, fallback: T): T {
  return (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

export type IdentityDirectoryOptions = {
  readonly clock: Clock;
  /** Absent until T03-015: stale groups cannot be refreshed. */
  readonly groups?: GroupSource;
};

/**
 * Who the acting account is in the tenant (`tenant_users`): status, account type and cached
 * groups. An unreadable cache counts as no cache; an unknown status or type denies.
 */
export class IdentityDirectory {
  readonly #clock: Clock;
  readonly #source: GroupSource | undefined;

  constructor(options: IdentityDirectoryOptions) {
    this.#clock = options.clock;
    this.#source = options.groups;
  }

  async lookup(tx: Tx, tenantId: TenantId, accountId: string): Promise<DirectoryEntry | null> {
    const row = await readDirectoryEntry(tx, tenantId, accountId);
    if (row === null) return null;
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
   * Groups fresh enough for the evaluation: the cache when young enough, else a refresh. When no
   * refresh succeeds a controlled evaluation fails ({@link GroupsUnavailableError}); any other uses
   * a cache within the stale tolerance, or no groups at all.
   */
  async groupsFor(
    tx: Tx,
    tenantId: TenantId,
    accountId: string,
    cached: GroupMembershipView | null,
    controlled: boolean,
  ): Promise<{ readonly view: GroupMembershipView; readonly refreshed: boolean }> {
    const now = this.#clock.now();
    const age = cached === null ? Infinity : (Date.parse(now) - Date.parse(cached.syncedAt)) / 1000;
    const maxAge = controlled ? GROUP_FRESHNESS_SECONDS.controlled : GROUP_FRESHNESS_SECONDS.other;
    if (cached !== null && age <= maxAge) return { view: cached, refreshed: false };

    if (this.#source !== undefined) {
      try {
        return { view: await this.#source.refresh(tx, tenantId, accountId), refreshed: true };
      } catch {
        // Fall back to the cache as below; the source reports its own failures.
      }
    }
    if (controlled) throw new GroupsUnavailableError();
    if (cached !== null && age <= GROUP_FRESHNESS_SECONDS.staleTolerance) {
      return { view: cached, refreshed: false };
    }
    return { view: { groupIds: new Set(), syncedAt: now }, refreshed: false };
  }
}
