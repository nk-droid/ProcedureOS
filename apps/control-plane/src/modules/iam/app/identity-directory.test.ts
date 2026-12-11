import type { Instant, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupMembershipView } from '../domain/evaluator/evaluate.js';
import type {
  StoredDirectoryEntry,
  StoredGroupMemberships,
} from '../infra/directory-repository.js';
import { GroupsUnavailableError, IdentityDirectory } from './identity-directory.js';
import type {
  AccountProfile,
  DirectorySource,
  GroupListing,
  GroupLookupEvent,
} from './identity-directory.js';

/** `tenant_users` in memory: the repository is mocked, so no SQL runs. */
const repo = vi.hoisted(() => ({
  rows: new Map<string, StoredDirectoryEntry>(),
  inserted: [] as unknown[],
  saved: [] as { accountId: string; memberships: StoredGroupMemberships }[],
}));

vi.mock('../infra/directory-repository.js', () => ({
  readDirectoryEntry: (_tx: Tx, _tenantId: TenantId, accountId: string) =>
    Promise.resolve(repo.rows.get(accountId) ?? null),
  insertDirectoryEntry: (
    _tx: Tx,
    _tenantId: TenantId,
    entry: { accountId: string; accountType: string; status: string },
  ) => {
    repo.inserted.push(entry);
    if (!repo.rows.has(entry.accountId)) {
      repo.rows.set(entry.accountId, {
        accountType: entry.accountType,
        status: entry.status,
        groupMemberships: null,
      });
    }
    return Promise.resolve();
  },
  writeGroupMemberships: (
    _tx: Tx,
    _tenantId: TenantId,
    accountId: string,
    memberships: StoredGroupMemberships,
  ) => {
    repo.saved.push({ accountId, memberships });
    return Promise.resolve();
  },
}));

const TX = Object.freeze({}) as Tx;
const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const NOW = '2026-12-11T10:00:00.000Z';
const CTX: TrustedContext = trustedContext({ tenantId: TENANT });

const cachedAgo = (seconds: number): GroupMembershipView => ({
  groupIds: new Set(['grp-cached']),
  syncedAt: new Date(Date.parse(NOW) - seconds * 1000).toISOString() as Instant,
});

const NO_PROFILE = (): Promise<AccountProfile | null> => Promise.reject(new Error('not used'));

/** A source answering `groups` (or failing with it); counts its calls. */
function source(
  groups: GroupListing | Error = { groupIds: ['grp-fresh'], truncated: false },
  profileOf: DirectorySource['profileOf'] = NO_PROFILE,
) {
  const calls: string[] = [];
  const answer: DirectorySource = {
    profileOf,
    groupsOf: (_ctx, accountId) => {
      calls.push(accountId);
      return groups instanceof Error ? Promise.reject(groups) : Promise.resolve(groups);
    },
  };
  return { answer, calls };
}

let transactions = 0;
const db = {
  withTenantTx: <T>(_ctx: TrustedContext, _opts: object, fn: (tx: Tx) => Promise<T>) => {
    transactions += 1;
    return fn(TX);
  },
};

function directory(sync?: DirectorySource, events: GroupLookupEvent[] = []) {
  return new IdentityDirectory({
    clock: new FixedClock(NOW),
    ...(sync === undefined ? {} : { sync: { source: sync, db } }),
    onGroupLookup: (event) => events.push(event),
  });
}

const groupsFor = (d: IdentityDirectory, cached: GroupMembershipView | null, controlled: boolean) =>
  d.groupsFor(CTX, 'acc-1', cached, controlled);

const ids = (view: GroupMembershipView) => [...view.groupIds];

beforeEach(() => {
  repo.rows.clear();
  repo.inserted.length = 0;
  repo.saved.length = 0;
  transactions = 0;
});

describe('IdentityDirectory.groupsFor (T03-015 freshness classes)', () => {
  it('uses the cache within 60 s for controlled and 900 s for other evaluations', async () => {
    const events: GroupLookupEvent[] = [];
    const { answer, calls } = source();
    const d = directory(answer, events);
    expect(ids((await groupsFor(d, cachedAgo(60), true)).view)).toEqual(['grp-cached']);
    expect(ids((await groupsFor(d, cachedAgo(900), false)).view)).toEqual(['grp-cached']);
    expect([calls, transactions]).toEqual([[], 0]);
    expect(events).toEqual([
      { freshnessClass: 'controlled', cacheAgeSeconds: 60, outcome: 'cached' },
      { freshnessClass: 'other', cacheAgeSeconds: 900, outcome: 'cached' },
    ]);
  });

  it('refreshes an older or missing cache and stores it with the truncation flag', async () => {
    const events: GroupLookupEvent[] = [];
    const { answer } = source({ groupIds: ['grp-fresh', 'grp-fresh'], truncated: true });
    const result = await groupsFor(directory(answer, events), cachedAgo(61), true);
    expect([ids(result.view), result.view.syncedAt, result.refreshed]).toEqual([
      ['grp-fresh'],
      NOW,
      true,
    ]);
    expect(repo.saved).toEqual([
      {
        accountId: 'acc-1',
        memberships: { groupIds: ['grp-fresh'], syncedAt: NOW, truncated: true, source: 'GATEWAY' },
      },
    ]);
    expect((await groupsFor(directory(answer), null, false)).refreshed).toBe(true);
    expect(events).toEqual([{ freshnessClass: 'controlled', cacheAgeSeconds: 61, outcome: 'ok' }]);
  });

  it('fails a controlled evaluation it cannot confirm, keeping the cause', async () => {
    const down = new Error('gateway down');
    const events: GroupLookupEvent[] = [];
    await expect(
      groupsFor(directory(undefined, events), cachedAgo(61), true),
    ).rejects.toBeInstanceOf(GroupsUnavailableError);
    const failure: unknown = await groupsFor(
      directory(source(down).answer, events),
      null,
      true,
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GroupsUnavailableError);
    expect((failure as Error).cause).toBe(down);
    expect(events.map((e) => e.outcome)).toEqual(['failed', 'failed']);
    expect(repo.saved).toEqual([]);
  });

  it('lets other evaluations use a stale cache up to an hour, then no groups', async () => {
    const events: GroupLookupEvent[] = [];
    const failing = source(new Error('gateway down')).answer;
    const withinHour = await groupsFor(directory(failing, events), cachedAgo(3_600), false);
    expect(ids(withinHour.view)).toEqual(['grp-cached']);
    const pastHour = await groupsFor(directory(failing, events), cachedAgo(3_601), false);
    expect(ids(pastHour.view)).toEqual([]);
    expect(ids((await groupsFor(directory(), null, false)).view)).toEqual([]);
    expect(events.map((e) => e.outcome)).toEqual(['stale_used', 'failed']);
  });

  it('refreshes once per tenant and account at a time (single flight)', async () => {
    const releases: ((listing: GroupListing) => void)[] = [];
    const slow: DirectorySource = {
      profileOf: NO_PROFILE,
      groupsOf: () =>
        new Promise((resolve) => {
          releases.push(resolve);
        }),
    };
    const d = directory(slow);
    const first = groupsFor(d, null, true);
    const second = groupsFor(d, cachedAgo(901), false);
    const other = d.groupsFor(CTX, 'acc-2', null, true);
    const otherTenant = d.groupsFor(
      trustedContext({ tenantId: 'tnt_01JF0000000000000000000002' }),
      'acc-1',
      null,
      true,
    );
    await vi.waitFor(() => {
      expect(releases).toHaveLength(3);
    });
    releases[0]?.({ groupIds: ['grp-a'], truncated: false });
    releases[1]?.({ groupIds: ['grp-b'], truncated: false });
    releases[2]?.({ groupIds: ['grp-c'], truncated: false });
    expect(ids((await first).view)).toEqual(['grp-a']);
    expect(ids((await second).view)).toEqual(['grp-a']);
    expect(ids((await other).view)).toEqual(['grp-b']);
    expect(ids((await otherTenant).view)).toEqual(['grp-c']);
    // A finished refresh is forgotten: the next stale lookup asks again.
    void groupsFor(d, null, true);
    await vi.waitFor(() => {
      expect(releases).toHaveLength(4);
    });
  });

  it('caps the cache at 2,000 groups and flags it truncated', async () => {
    const many = Array.from({ length: 2_001 }, (_, i) => `grp-${String(i)}`);
    const { answer } = source({ groupIds: many, truncated: false });
    const { view } = await groupsFor(directory(answer), null, false);
    expect(view.groupIds.size).toBe(2_000);
    expect(repo.saved[0]?.memberships.truncated).toBe(true);
  });
});

describe('IdentityDirectory.lookup (JIT, S03-DR-022)', () => {
  const profile = (p: AccountProfile | null) => () => Promise.resolve(p);

  it('reads the stored entry and never asks the source for a known account', async () => {
    repo.rows.set('acc-1', {
      accountType: 'atlassian',
      status: 'ACTIVE',
      groupMemberships: { groupIds: ['g1'], syncedAt: NOW, truncated: false, source: 'GATEWAY' },
    });
    const asked = vi.fn(profile(null));
    const entry = await directory(source(undefined, asked).answer).lookup(TX, CTX, 'acc-1');
    expect(entry?.standing).toEqual({ status: 'ACTIVE', accountType: 'atlassian' });
    expect([...(entry?.groups?.groupIds ?? [])]).toEqual(['g1']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('reads an unknown status, type or unreadable cache as denying', async () => {
    repo.rows.set('acc-1', { accountType: 'robot', status: 'GONE', groupMemberships: { x: 1 } });
    expect(await directory().lookup(TX, CTX, 'acc-1')).toEqual({
      standing: { status: 'UNKNOWN', accountType: 'unknown' },
      groups: null,
    });
  });

  it('adds an account Atlassian knows on its first request', async () => {
    const d = directory(
      source(undefined, profile({ accountType: 'atlassian', active: true, displayName: 'Ann' }))
        .answer,
    );
    expect(await d.lookup(TX, CTX, 'acc-new')).toEqual({
      standing: { status: 'ACTIVE', accountType: 'atlassian' },
      groups: null,
    });
    expect(repo.inserted).toEqual([
      { accountId: 'acc-new', accountType: 'atlassian', status: 'ACTIVE', displayName: 'Ann' },
    ]);
    expect(transactions).toBe(1);
  });

  it('records inactive and non-Atlassian accounts as such, so they are denied', async () => {
    const d = directory(
      source(undefined, profile({ accountType: 'customer', active: false })).answer,
    );
    expect((await d.lookup(TX, CTX, 'acc-c'))?.standing).toEqual({
      status: 'INACTIVE',
      accountType: 'customer',
    });
  });

  it('adds nobody without a source, or when Atlassian does not know the account', async () => {
    expect(await directory().lookup(TX, CTX, 'acc-x')).toBeNull();
    expect(await directory(source(undefined, profile(null)).answer).lookup(TX, CTX, 'acc-x')).toBe(
      null,
    );
    expect(repo.inserted).toEqual([]);
  });

  it('fails when Atlassian cannot answer', async () => {
    const down = () => Promise.reject(new Error('gateway down'));
    await expect(
      directory(source(undefined, down).answer).lookup(TX, CTX, 'acc-x'),
    ).rejects.toThrow('gateway down');
    expect(repo.inserted).toEqual([]);
  });
});
