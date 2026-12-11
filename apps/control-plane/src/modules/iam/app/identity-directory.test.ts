import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { FixedClock } from '@procedureos/kernel/testing';
import { describe, expect, it } from 'vitest';
import type { GroupMembershipView } from '../domain/evaluator/evaluate.js';
import { GroupsUnavailableError, IdentityDirectory } from './identity-directory.js';
import type { GroupSource } from './identity-directory.js';

const TX = Object.freeze({}) as Tx;
const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const NOW = '2026-12-11T10:00:00.000Z';

const cachedAgo = (seconds: number): GroupMembershipView => ({
  groupIds: new Set(['grp-cached']),
  syncedAt: new Date(Date.parse(NOW) - seconds * 1000).toISOString() as Instant,
});

const FRESH: GroupMembershipView = { groupIds: new Set(['grp-fresh']), syncedAt: NOW as Instant };

function directory(source?: GroupSource) {
  return new IdentityDirectory({
    clock: new FixedClock(NOW),
    ...(source === undefined ? {} : { groups: source }),
  });
}

const groupsFor = (d: IdentityDirectory, cached: GroupMembershipView | null, controlled: boolean) =>
  d.groupsFor(TX, TENANT, 'acc-1', cached, controlled);

const ids = (view: GroupMembershipView) => [...view.groupIds];

describe('IdentityDirectory.groupsFor (T03-015 freshness classes)', () => {
  const failing: GroupSource = { refresh: () => Promise.reject(new Error('gateway down')) };
  const working: GroupSource = { refresh: () => Promise.resolve(FRESH) };

  it('uses the cache within 60 s for controlled and 900 s for other evaluations', async () => {
    const none = directory();
    expect(ids((await groupsFor(none, cachedAgo(60), true)).view)).toEqual(['grp-cached']);
    expect(ids((await groupsFor(none, cachedAgo(900), false)).view)).toEqual(['grp-cached']);
  });

  it('refreshes an older cache when a source is available', async () => {
    const result = await groupsFor(directory(working), cachedAgo(61), true);
    expect([ids(result.view), result.refreshed]).toEqual([['grp-fresh'], true]);
  });

  it('fails a controlled evaluation it cannot confirm', async () => {
    await expect(groupsFor(directory(), cachedAgo(61), true)).rejects.toBeInstanceOf(
      GroupsUnavailableError,
    );
    await expect(groupsFor(directory(failing), null, true)).rejects.toBeInstanceOf(
      GroupsUnavailableError,
    );
  });

  it('lets other evaluations use a stale cache up to an hour, then no groups', async () => {
    expect(ids((await groupsFor(directory(failing), cachedAgo(3_600), false)).view)).toEqual([
      'grp-cached',
    ]);
    expect(ids((await groupsFor(directory(), cachedAgo(3_601), false)).view)).toEqual([]);
    expect(ids((await groupsFor(directory(), null, false)).view)).toEqual([]);
  });
});
