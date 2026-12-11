import { describe, expect, it } from 'vitest';
import { PRINCIPALS } from '../../test/support/context.js';
import { callAs, jiraSetup } from '../../test/support/jira.js';
import { json, respond } from '../../test/support/scripted-transport.js';
import type { Reply } from '../../test/support/scripted-transport.js';
import type { TransportRequest } from '../transport/transport.js';

const asUser = callAs(PRINCIPALS.USER, 'IDENTITY_LOOKUP', 'USER');
const asApp = callAs(PRINCIPALS.SYSTEM_JOB, 'IDENTITY_LOOKUP', 'APP');

const userJson = (accountId: string, extra: Record<string, unknown> = {}) => ({
  self: 'https://example.invalid/rest/api/3/user',
  accountId,
  accountType: 'atlassian',
  active: true,
  displayName: `Name of ${accountId}`,
  emailAddress: 'never-kept@example.invalid',
  ...extra,
});

/** `GET /user?accountId=` over a directory; unknown accounts are 404. */
const directory =
  (users: Readonly<Record<string, Record<string, unknown>>>): Reply =>
  (request, options) => {
    const accountId = request.query?.['accountId'] ?? '';
    const user = users[accountId];
    return user === undefined ? respond(404)(request, options) : json(200, user)(request, options);
  };

const queryOf = (request: TransportRequest) => request.query ?? {};

describe('getUsers', () => {
  it('looks up each account as the user, in request order, leaving out unknown ones', async () => {
    const { client, settle, transport } = jiraSetup(
      directory({ a1: userJson('a1'), c3: userJson('c3', { active: false }) }),
    );
    const result = await settle(client(asUser).getUsers(['a1', 'b2', 'c3', 'a1']));
    expect(result.users).toEqual([
      { accountId: 'a1', accountType: 'atlassian', active: true, displayName: 'Name of a1' },
      { accountId: 'c3', accountType: 'atlassian', active: false, displayName: 'Name of c3' },
    ]);
    expect(result.meta).toMatchObject({ principalUsed: 'USER', accessContext: 'INVOKING_USER' });
    expect(transport.calls.map((c) => [c.request.path, queryOf(c.request)])).toEqual([
      ['/rest/api/3/user', { accountId: 'a1' }],
      ['/rest/api/3/user', { accountId: 'b2' }],
      ['/rest/api/3/user', { accountId: 'c3' }],
    ]);
  });

  it('returns IDs and status only as the app (IDENTITY_METADATA_ONLY)', async () => {
    const { client, settle } = jiraSetup(directory({ a1: userJson('a1') }));
    const result = await settle(client(asApp).getUsers(['a1']));
    expect(result.users).toEqual([{ accountId: 'a1', accountType: 'atlassian', active: true }]);
    expect(result.meta).toMatchObject({
      principalUsed: 'APP',
      accessContext: 'APP_SERVICE_PRINCIPAL',
    });
  });

  it('still carries meta when no account is known', async () => {
    const { client, settle } = jiraSetup(respond(404));
    const result = await settle(client(asApp).getUsers(['x1', 'x2']));
    expect(result).toEqual({
      users: [],
      meta: {
        retrievedAt: '2026-12-10T12:00:00.000Z',
        principalUsed: 'APP',
        transport: 'FORGE_REMOTE',
        durationMs: 0,
        accessContext: 'APP_SERVICE_PRINCIPAL',
      },
    });
  });

  it('fails the whole lookup on any other failure', async () => {
    const { client, failure } = jiraSetup((request, options) =>
      queryOf(request)['accountId'] === 'b2'
        ? respond(403)(request, options)
        : json(200, userJson(queryOf(request)['accountId'] ?? ''))(request, options),
    );
    expect(await failure(client(asUser).getUsers(['a1', 'b2', 'c3']))).toMatchObject({
      code: 'SOURCE_ACCESS_DENIED',
    });
  });

  it('treats a body naming another account as invalid', async () => {
    const { client, failure } = jiraSetup(json(200, userJson('someone-else')));
    expect(await failure(client(asApp).getUsers(['a1']))).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
      detail: { row: 'BODY_INVALID' },
    });
  });

  it('keeps at most four lookups in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const setup = jiraSetup((request, options) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise((resolve) => {
        setup.time.schedule(() => {
          inFlight -= 1;
          const id = queryOf(request)['accountId'] ?? '';
          void json(200, userJson(id))(request, options).then(resolve);
        }, 100);
      });
    });
    const ids = Array.from({ length: 12 }, (_, i) => `u${String(i)}`);
    const result = await setup.settle(setup.client(asApp).getUsers(ids));
    expect(result.users.map((u) => u.accountId)).toEqual(ids);
    expect(peak).toBe(4);
  });

  it('validates account IDs before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(respond(404));
    const tooMany = Array.from({ length: 201 }, (_, i) => `u${String(i)}`);
    for (const ids of [[], ['a b'], ['../x'], ['a&accountId=b'], tooMany]) {
      expect(await failure(client(asUser).getUsers(ids))).toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(transport.calls).toHaveLength(0);
  });

  it('is denied to the app for display, under the principal policy', async () => {
    const { client, failure, transport } = jiraSetup(respond(404));
    const appDisplay = callAs(PRINCIPALS.APP, 'DISPLAY_READ', 'APP');
    expect(await failure(client(appDisplay).getUsers(['a1']))).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(transport.calls).toHaveLength(0);
  });
});

describe('getUserGroups (S03 group-membership cache)', () => {
  it('returns groups by stable ID, dropping ones without an ID and duplicates', async () => {
    const groups = [
      { name: 'quality-approvers', groupId: 'g-1', self: 'x' },
      { name: 'legacy', groupId: null },
      { name: 'quality-approvers', groupId: 'g-1' },
      { name: 'site-admins', groupId: 'g-2' },
    ];
    const { client, settle, transport } = jiraSetup(json(200, groups));
    const asUserResult = await settle(client(asUser).getUserGroups('a1'));
    expect(asUserResult).toMatchObject({
      groups: [
        { groupId: 'g-1', name: 'quality-approvers' },
        { groupId: 'g-2', name: 'site-admins' },
      ],
      truncated: false,
    });
    expect(transport.calls[0]!.request).toMatchObject({
      path: '/rest/api/3/user/groups',
      query: { accountId: 'a1' },
    });

    const app = jiraSetup(json(200, groups));
    const asAppResult = await app.settle(app.client(asApp).getUserGroups('a1'));
    expect(asAppResult.groups).toEqual([{ groupId: 'g-1' }, { groupId: 'g-2' }]);
  });

  it('flags more than 2,000 groups as truncated', async () => {
    const many = Array.from({ length: 2_001 }, (_, i) => ({
      name: `g${String(i)}`,
      groupId: `id-${String(i)}`,
    }));
    const { client, settle } = jiraSetup(json(200, many));
    const result = await settle(client(asApp).getUserGroups('a1'));
    expect(result.groups).toHaveLength(2_000);
    expect(result.truncated).toBe(true);
  });

  it('maps an unknown account to NOT_FOUND and is limited to IDENTITY_LOOKUP', async () => {
    const { client, failure } = jiraSetup(respond(404));
    expect(await failure(client(asApp).getUserGroups('gone'))).toMatchObject({
      code: 'NOT_FOUND',
    });
    const display = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');
    expect(await failure(client(display).getUserGroups('a1'))).toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('findGroups', () => {
  it('searches by free text with a clamped maximum', async () => {
    const { client, settle, transport } = jiraSetup(
      json(200, {
        header: 'Showing 2 of 2 matching groups',
        total: 2,
        groups: [
          { name: 'quality', groupId: 'g-1', html: '<b>quality</b>' },
          { name: 'quality-leads', groupId: 'g-2', html: '<b>quality</b>-leads' },
        ],
      }),
    );
    const result = await settle(client(asUser).findGroups({ query: 'quality "x"', max: 500 }));
    expect(result.groups).toEqual([
      { groupId: 'g-1', name: 'quality' },
      { groupId: 'g-2', name: 'quality-leads' },
    ]);
    expect(transport.calls[0]!.request).toMatchObject({
      path: '/rest/api/3/groups/picker',
      query: { query: 'quality "x"', maxResults: '100' },
    });
  });

  it('rejects control characters and over-long text before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(json(200, { groups: [] }));
    for (const query of ['a\nb', 'x'.repeat(201)]) {
      expect(await failure(client(asUser).findGroups({ query }))).toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(transport.calls).toHaveLength(0);
  });
});

describe('groupMembers', () => {
  /** `GET /group/member` over `total` members with offset paging. */
  const members =
    (total: number): Reply =>
    (request, options) => {
      const q = queryOf(request);
      const startAt = Number(q['startAt']);
      const count = Math.max(0, Math.min(Number(q['maxResults']), total - startAt));
      const values = Array.from({ length: count }, (_, i) => userJson(`m${String(startAt + i)}`));
      return json(200, {
        startAt,
        maxResults: Number(q['maxResults']),
        total,
        isLast: startAt + count >= total,
        values,
      })(request, options);
    };

  it('pages by offset until the last page', async () => {
    const { client, settle, transport } = jiraSetup(members(120));
    const page = await settle(client(asUser).groupMembers('g-1'));
    expect(page).toMatchObject({ resultCount: 120, truncated: false, pagesFetched: 3 });
    expect(transport.calls.map((c) => queryOf(c.request))).toEqual([
      { groupId: 'g-1', startAt: '0', maxResults: '50', includeInactiveUsers: 'false' },
      { groupId: 'g-1', startAt: '50', maxResults: '50', includeInactiveUsers: 'false' },
      { groupId: 'g-1', startAt: '100', maxResults: '50', includeInactiveUsers: 'false' },
    ]);
  });

  it('stops at the default cap of 200 with truncated=true', async () => {
    const { client, settle } = jiraSetup(members(250));
    const page = await settle(client(asApp).groupMembers('g-1'));
    expect(page).toMatchObject({ resultCount: 200, truncated: true, pagesFetched: 4 });
    expect(page.items[0]).toEqual({ accountId: 'm0', accountType: 'atlassian', active: true });
  });

  it('treats an empty page that is not the last as truncated', async () => {
    const { client, settle } = jiraSetup(json(200, { values: [], isLast: false }));
    const page = await settle(client(asUser).groupMembers('g-1'));
    expect(page).toMatchObject({ resultCount: 0, truncated: true, pagesFetched: 1 });
  });

  it('fails the whole list when a page fails', async () => {
    let call = 0;
    const { client, failure } = jiraSetup((request, options) => {
      call += 1;
      return call === 2 ? respond(500)(request, options) : members(120)(request, options);
    });
    expect(await failure(client(asApp).groupMembers('g-1'))).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
    });
  });

  it('validates the group ID before any I/O', async () => {
    const { client, failure, transport } = jiraSetup(members(1));
    for (const groupId of ['', 'g 1', '../g', 'g?x=1']) {
      expect(await failure(client(asUser).groupMembers(groupId))).toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(transport.calls).toHaveLength(0);
  });
});

describe('isSiteOrProductAdmin (S03 bootstrap claim)', () => {
  const permissions = (administer: boolean, systemAdmin: boolean) =>
    json(200, {
      permissions: {
        ADMINISTER: { id: '0', key: 'ADMINISTER', type: 'GLOBAL', havePermission: administer },
        SYSTEM_ADMIN: {
          id: '44',
          key: 'SYSTEM_ADMIN',
          type: 'GLOBAL',
          havePermission: systemAdmin,
        },
      },
    });

  it('checks the caller’s global admin permissions as the user', async () => {
    const outcomes: boolean[] = [];
    for (const [administer, systemAdmin] of [
      [true, false],
      [false, true],
      [false, false],
    ] as const) {
      const { client, settle, transport } = jiraSetup(permissions(administer, systemAdmin));
      const result = await settle(client(asUser).isSiteOrProductAdmin());
      outcomes.push(result.admin);
      expect(transport.calls[0]!.request).toMatchObject({
        method: 'GET',
        path: '/rest/api/3/mypermissions',
        query: { permissions: 'ADMINISTER,SYSTEM_ADMIN' },
      });
      expect(transport.calls[0]!.as).toBe('USER');
    }
    expect(outcomes).toEqual([true, true, false]);
  });

  it('refuses to answer as the app or outside IDENTITY_LOOKUP', async () => {
    const { client, failure, transport } = jiraSetup(permissions(true, true));
    expect(await failure(client(asApp).isSiteOrProductAdmin())).toMatchObject({
      code: 'FORBIDDEN',
    });
    const display = callAs(PRINCIPALS.USER, 'DISPLAY_READ', 'USER');
    expect(await failure(client(display).isSiteOrProductAdmin())).toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(transport.calls).toHaveLength(0);
  });

  it('never reads a missing permission as "not an admin"', async () => {
    const { client, failure } = jiraSetup(
      json(200, { permissions: { ADMINISTER: { havePermission: false } } }),
    );
    expect(await failure(client(asUser).isSiteOrProductAdmin())).toMatchObject({
      code: 'SOURCE_UNAVAILABLE',
    });
  });

  it('works for an agent acting for the user', async () => {
    const agent = callAs(PRINCIPALS.AGENT_ON_BEHALF_OF_USER, 'IDENTITY_LOOKUP', 'USER');
    const { client, settle } = jiraSetup(permissions(false, false));
    await expect(settle(client(agent).isSiteOrProductAdmin())).resolves.toMatchObject({
      admin: false,
    });
  });
});
