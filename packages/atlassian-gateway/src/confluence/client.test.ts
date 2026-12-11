import { describe, expect, it } from 'vitest';
import { PRINCIPALS, contextFor } from '../testing/context.js';
import {
  PAGE_ID,
  SPACE_ID,
  v1Hit,
  v2List,
  v2Page,
  v2Space,
  v2Version,
} from '../testing/fixtures/confluence.js';
import { ManualTime } from '../testing/manual-time.js';
import { ScriptedTransport, json, respond } from '../../test/support/scripted-transport.js';
import type { Reply } from '../../test/support/scripted-transport.js';
import { buildCql, cql } from '../cql/builder.js';
import type { Cql } from '../cql/builder.js';
import type { GatewayError } from '../errors/gateway-error.js';
import { createGatewayCore } from '../http/request.js';
import { CONFLUENCE_CLIENT_METHODS, createConfluenceClient } from './client.js';

const USER = contextFor(PRINCIPALS.USER);
const JOB = contextFor(PRINCIPALS.SYSTEM_JOB);

function setup(replies: readonly Reply[]) {
  const time = new ManualTime();
  const transport = new ScriptedTransport(time, replies);
  const core = createGatewayCore({ transport, clock: time, scheduler: time, random: () => 0.5 });
  const run = <T>(promise: Promise<T>): Promise<T> => time.run(promise);
  const fail = (promise: Promise<unknown>): Promise<GatewayError> =>
    time.run(promise).then(
      () => {
        throw new Error('expected the call to fail');
      },
      (error: unknown) => error as GatewayError,
    );
  return { transport, core, run, fail };
}

const picker = (core: ReturnType<typeof setup>['core']) =>
  createConfluenceClient(core, { ctx: USER, operationClass: 'DISPLAY_READ', as: 'USER' });
const versionCheck = (core: ReturnType<typeof setup>['core']) =>
  createConfluenceClient(core, { ctx: JOB, operationClass: 'SOURCE_VERSION_METADATA', as: 'APP' });

describe('listPageVersions', () => {
  it('lists versions newest first as the app, following the cursor', async () => {
    const { core, transport, run } = setup([
      json(200, v2List([v2Version(3), v2Version(2)], 'next=1', '/wiki/api/v2/pages/1/versions')),
      json(200, v2List([v2Version(1)])),
    ]);
    const list = await run(versionCheck(core).listPageVersions(PAGE_ID, { pageSize: 2 }));
    expect(list).toMatchObject({
      items: [{ version: 3 }, { version: 2 }, { version: 1 }],
      resultCount: 3,
      truncated: false,
      pagesFetched: 2,
      meta: { principalUsed: 'APP', accessContext: 'APP_SERVICE_PRINCIPAL' },
    });
    expect(transport.calls.map((c) => [c.as, c.request.path, c.request.query])).toEqual([
      ['APP', `/wiki/api/v2/pages/${PAGE_ID}/versions`, { limit: '2', sort: '-modified-date' }],
      [
        'APP',
        `/wiki/api/v2/pages/${PAGE_ID}/versions`,
        { limit: '2', sort: '-modified-date', cursor: 'next=1' },
      ],
    ]);
  });

  it('fails the whole list when a later page fails', async () => {
    const { core, fail } = setup([json(200, v2List([v2Version(2)], 'c1')), respond(500)]);
    const error = await fail(versionCheck(core).listPageVersions(PAGE_ID, { pageSize: 1 }));
    expect(error.code).toBe('SOURCE_UNAVAILABLE');
  });
});

describe('getSpace', () => {
  it('reads a space by numeric ID', async () => {
    const { core, transport, run } = setup([json(200, v2Space())]);
    const { space } = await run(picker(core).getSpace(SPACE_ID));
    expect(space).toEqual({
      spaceId: SPACE_ID,
      key: 'QS',
      name: 'Quality System',
      homepageId: '98310',
    });
    expect(transport.calls[0]?.request).toEqual({
      product: 'CONFLUENCE',
      method: 'GET',
      path: `/wiki/api/v2/spaces/${SPACE_ID}`,
    });
  });

  it('reads a space by key through the keys filter', async () => {
    const { core, transport, run } = setup([json(200, v2List([v2Space()]))]);
    await expect(run(picker(core).getSpace('QS'))).resolves.toMatchObject({
      space: { spaceId: SPACE_ID, key: 'QS' },
    });
    expect(transport.calls[0]?.request).toMatchObject({
      path: '/wiki/api/v2/spaces',
      query: { keys: 'QS' },
    });
  });

  it('is NOT_FOUND when no space has exactly that key', async () => {
    const { core, fail } = setup([json(200, v2List([v2Space({ key: 'QSX' })]))]);
    await expect(fail(picker(core).getSpace('QS'))).resolves.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects malformed IDs and keys before any I/O', async () => {
    const { core, transport, fail } = setup([json(200, v2Space())]);
    const codes = await Promise.all(
      ['', 'QS,HR', 'Q S', '../x', 'QS"', '~'].map((value) =>
        fail(picker(core).getSpace(value)).then((e) => e.code),
      ),
    );
    expect(codes).toEqual(codes.map(() => 'VALIDATION_FAILED'));
    expect(transport.calls).toEqual([]);
  });
});

describe('searchPages', () => {
  const query = buildCql({
    type: 'page',
    where: cql.and(cql.space('QS'), cql.text('torque "wrench"')),
    orderBy: { field: 'lastmodified', direction: 'desc' },
  });

  it('sends builder CQL with a metadata-only expansion and maps the hits', async () => {
    const { core, transport, run } = setup([
      json(200, v2List([v1Hit('101'), v1Hit('102', { type: 'blogpost' })])),
    ]);
    const list = await run(picker(core).searchPages({ cql: query, pageSize: 10 }));
    expect(list).toMatchObject({
      items: [{ pageId: '101', spaceKey: 'QS', version: 3 }],
      truncated: false,
      pagesFetched: 1,
    });
    expect(list.items[0]).not.toHaveProperty('excerpt');
    expect(transport.calls[0]?.request).toEqual({
      product: 'CONFLUENCE',
      method: 'GET',
      path: '/wiki/rest/api/content/search',
      query: {
        cql: 'type = "page" AND (space = "QS" AND text ~ "torque \\"wrench\\"") ORDER BY lastmodified DESC',
        limit: '10',
        expand: 'space,version',
      },
    });
  });

  it('reports truncation at maxResults', async () => {
    const { core, run } = setup([json(200, v2List([v1Hit('1'), v1Hit('2')], 'more'))]);
    await expect(
      run(picker(core).searchPages({ cql: query, pageSize: 2, maxResults: 2 })),
    ).resolves.toMatchObject({ resultCount: 2, truncated: true, pagesFetched: 1 });
  });

  it('accepts only builder output', async () => {
    const { core, transport, fail } = setup([json(200, v2List([]))]);
    // @ts-expect-error -- raw strings are not Cql
    const error = await fail(picker(core).searchPages({ cql: 'space = QS' }));
    expect(error.code).toBe('VALIDATION_FAILED');
    const tooLong = `type = "page" AND ${'x'.repeat(4_000)}` as Cql;
    await expect(fail(picker(core).searchPages({ cql: tooLong }))).resolves.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(transport.calls).toEqual([]);
  });

  it.each([
    ['an OR clause after the page clause', 'type = "page" OR space = "HR"'],
    ['a spliced clause', 'type = "page" AND space = "QS" OR type = "blogpost"'],
    ['an unquoted value', 'type = "page" AND space = HR'],
    ['an invalid space key', 'type = "page" AND space = "Q S"'],
    ['an invalid page ID', 'type = "page" AND id = "１２３"'],
    ['an unknown field', 'type = "page" AND creator = "acc-1"'],
    ['an unknown operator', 'type = "page" AND space != "QS"'],
    ['mixed keywords in a group', 'type = "page" AND (space = "QS" AND id = "1" OR id = "2")'],
    ['an unbalanced group', 'type = "page" AND (space = "QS" AND id = "1"'],
    ['an unescaped quote', 'type = "page" AND text ~ "a" OR "b"'],
    ['an unknown escape', 'type = "page" AND text ~ "a\\nb"'],
    ['untrimmed free text', 'type = "page" AND text ~ " torque"'],
    ['a one-value list', 'type = "page" AND id IN ("1")'],
    ['an ancestor list', 'type = "page" AND ancestor IN ("1", "2")'],
    ['an unknown order field', 'type = "page" ORDER BY creator ASC'],
    ['a lower-case direction', 'type = "page" ORDER BY title asc'],
    ['a trailing clause', 'type = "page" ORDER BY title ASC, created DESC'],
    ['a blog post query', 'type = "blogpost"'],
    ['deep nesting', `type = "page" AND ${'('.repeat(100_000)}`],
  ])('rejects a forged string with %s before any I/O', async (_name, text) => {
    const { core, transport, fail } = setup([json(200, v2List([]))]);
    const error = await fail(picker(core).searchPages({ cql: text as Cql }));
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(transport.calls).toEqual([]);
  });
});

describe('read-only client (S15-DR-041)', () => {
  it('exposes exactly the five read methods and sends only GET', async () => {
    const { core, transport, run } = setup([
      json(200, v2Page()),
      json(200, v2Page()),
      json(200, v2List([v2Version(1)])),
      json(200, v2Space()),
      json(200, v2List([v1Hit('1')])),
    ]);
    const client = picker(core);
    expect(Object.keys(client).sort()).toEqual([...CONFLUENCE_CLIENT_METHODS].sort());
    expect(Object.isFrozen(client)).toBe(true);
    await run(client.getPage(PAGE_ID, { body: 'none' }));
    await run(client.getPageVersionMetadata(PAGE_ID));
    await run(client.listPageVersions(PAGE_ID));
    await run(client.getSpace(SPACE_ID));
    await run(client.searchPages({ cql: buildCql({ type: 'page' }) }));
    expect(transport.calls).toHaveLength(5);
    expect(new Set(transport.calls.map((c) => c.request.method))).toEqual(new Set(['GET']));
    expect(transport.calls.every((c) => c.request.body === undefined)).toBe(true);
  });
});
