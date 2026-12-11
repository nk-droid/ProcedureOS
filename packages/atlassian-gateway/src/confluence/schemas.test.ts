import { describe, expect, it } from 'vitest';
import {
  ADF_VALUE,
  PAGE_ID,
  SITE_BASE,
  SPACE_ID,
  STORAGE_VALUE,
  WEB_PATH,
  v1Hit,
  v2List,
  v2Page,
  v2Space,
  v2Version,
  withBody,
} from '../testing/fixtures/confluence.js';
import {
  contentSearchSchema,
  cursorFromNext,
  pageSchema,
  pageVersionMetadataSchema,
  pageVersionsSchema,
  spaceSchema,
  spacesByKeySchema,
  toPageStatus,
} from './schemas.js';

const parsed = <T>(result: { success: true; data: T } | { success: false }): T => {
  if (!result.success) throw new Error('expected the schema to accept the body');
  return result.data;
};

describe('pageVersionMetadataSchema (S15-DR-016)', () => {
  it('maps version fields and drops everything else, a body included', () => {
    const data = parsed(
      pageVersionMetadataSchema.safeParse(v2Page(withBody('storage', STORAGE_VALUE))),
    );
    expect(data).toEqual({
      pageId: PAGE_ID,
      spaceId: SPACE_ID,
      status: 'current',
      version: 7,
      versionCreatedAt: '2026-12-01T09:30:00.000Z',
      versionAuthorAccountId: 'acc-editor',
      minorEdit: false,
    });
  });

  it('reports a trashed page as trashed', () => {
    const data = parsed(pageVersionMetadataSchema.safeParse(v2Page({ status: 'trashed' })));
    expect(data.status).toBe('trashed');
  });

  it('normalizes offsets to UTC instants and tolerates missing optional fields', () => {
    const version = { number: 2, createdAt: '2026-12-01T10:30:00+01:00' };
    expect(parsed(pageVersionMetadataSchema.safeParse(v2Page({ version })))).toEqual({
      pageId: PAGE_ID,
      spaceId: SPACE_ID,
      status: 'current',
      version: 2,
      versionCreatedAt: '2026-12-01T09:30:00.000Z',
    });
  });

  it('rejects bodies missing or mistyping the fields it uses', () => {
    for (const broken of [
      v2Page({ id: 'abc' }),
      v2Page({ id: 163842 }),
      v2Page({ spaceId: undefined }),
      v2Page({ version: { number: 0, createdAt: '2026-12-01T09:30:00.000Z' } }),
      v2Page({ version: { number: 1, createdAt: 'yesterday' } }),
      v2Page({ status: 7 }),
      null,
      'page',
    ]) {
      expect(pageVersionMetadataSchema.safeParse(broken).success).toBe(false);
    }
  });
});

describe('toPageStatus', () => {
  it('keeps known statuses and maps anything else to unknown', () => {
    expect(['current', 'archived', 'draft', 'trashed', 'deleted'].map(toPageStatus)).toEqual([
      'current',
      'archived',
      'draft',
      'trashed',
      'deleted',
    ]);
    expect(['historical', 'CURRENT', '', 'constructor', '__proto__'].map(toPageStatus)).toEqual([
      'unknown',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ]);
  });
});

describe('pageSchema (S15-DR-040)', () => {
  it('returns the requested ADF body with page, version, author and link fields', () => {
    const body = withBody('atlas_doc_format', ADF_VALUE);
    expect(parsed(pageSchema('atlas_doc_format').safeParse(v2Page(body)))).toEqual({
      found: true,
      page: {
        pageId: PAGE_ID,
        spaceId: SPACE_ID,
        status: 'current',
        version: 7,
        versionCreatedAt: '2026-12-01T09:30:00.000Z',
        versionAuthorAccountId: 'acc-editor',
        minorEdit: false,
        title: 'QS-7.1 Torque wrench calibration',
        createdAt: '2026-11-02T08:00:00.000Z',
        createdByAccountId: 'acc-author',
        webPath: WEB_PATH,
        webUrl: `${SITE_BASE}${WEB_PATH}`,
        body: { representation: 'atlas_doc_format', value: ADF_VALUE },
      },
    });
  });

  it('returns storage XHTML when storage was requested', () => {
    const data = parsed(
      pageSchema('storage').safeParse(v2Page(withBody('storage', STORAGE_VALUE))),
    );
    expect(data).toMatchObject({
      found: true,
      page: { body: { representation: 'storage', value: STORAGE_VALUE } },
    });
  });

  it('returns no body for none, even when the upstream sent one', () => {
    const data = parsed(pageSchema('none').safeParse(v2Page(withBody('storage', STORAGE_VALUE))));
    expect(data).toMatchObject({ found: true, page: { body: null } });
  });

  it('fails when the requested representation is missing or different', () => {
    const storage = v2Page(withBody('storage', STORAGE_VALUE));
    expect(pageSchema('atlas_doc_format').safeParse(storage).success).toBe(false);
    const mislabelled = v2Page({
      body: { atlas_doc_format: { representation: 'storage', value: STORAGE_VALUE } },
    });
    expect(pageSchema('atlas_doc_format').safeParse(mislabelled).success).toBe(false);
    const nonText = v2Page({ body: { storage: { representation: 'storage', value: { a: 1 } } } });
    expect(pageSchema('storage').safeParse(nonText).success).toBe(false);
  });

  it('treats a trashed or deleted page as gone, whatever body it carries', () => {
    for (const status of ['trashed', 'deleted']) {
      expect(parsed(pageSchema('storage').safeParse(v2Page({ status })))).toEqual({ found: false });
      expect(parsed(pageSchema('none').safeParse(v2Page({ status })))).toEqual({ found: false });
    }
  });

  it('omits webUrl without a site base and refuses unsafe links', () => {
    const noBase = v2Page({ _links: { webui: WEB_PATH } });
    const data = parsed(pageSchema('none').safeParse(noBase));
    expect(data).toMatchObject({ found: true, page: { webPath: WEB_PATH } });
    expect(data.found && 'webUrl' in data.page).toBe(false);
    for (const links of [
      { webui: '//evil.example/x', base: SITE_BASE },
      { webui: '/\\evil.example', base: SITE_BASE },
      { webui: 'https://evil.example/x', base: SITE_BASE },
      { webui: WEB_PATH, base: 'http://site.example/wiki' },
      { webui: WEB_PATH, base: 'https://user:pass@site.example/wiki' },
      { webui: WEB_PATH, base: 'javascript:alert(1)' },
      {},
    ]) {
      expect(pageSchema('none').safeParse(v2Page({ _links: links })).success).toBe(false);
    }
  });
});

describe('cursorFromNext', () => {
  it('reads the cursor parameter of a relative or absolute next link', () => {
    expect(cursorFromNext('/wiki/api/v2/pages/1/versions?cursor=abc%3D%3D&limit=25')).toBe('abc==');
    expect(cursorFromNext('https://other.example/x?cursor=xyz')).toBe('xyz');
  });

  it('returns nothing for a link without a usable cursor', () => {
    for (const next of ['/x', '/x?cursor=', '/x?cursor=a%0Ab', `/x?cursor=${'a'.repeat(2_049)}`]) {
      expect(cursorFromNext(next)).toBeUndefined();
    }
  });
});

describe('pageVersionsSchema', () => {
  it('maps versions without their messages and carries the next cursor', () => {
    const data = parsed(pageVersionsSchema.safeParse(v2List([v2Version(2), v2Version(1)], 'c2')));
    expect(data).toEqual({
      items: [
        {
          version: 2,
          createdAt: '2026-12-02T10:00:00.000Z',
          authorAccountId: 'acc-2',
          minorEdit: true,
        },
        {
          version: 1,
          createdAt: '2026-12-01T10:00:00.000Z',
          authorAccountId: 'acc-1',
          minorEdit: false,
        },
      ],
      nextCursor: 'c2',
    });
  });

  it('has no cursor on the last page and fails on a next link without one', () => {
    expect(parsed(pageVersionsSchema.safeParse(v2List([])))).toEqual({ items: [] });
    const broken = { results: [], _links: { next: '/wiki/api/v2/pages/1/versions?limit=25' } };
    expect(pageVersionsSchema.safeParse(broken).success).toBe(false);
  });
});

describe('space schemas', () => {
  it('maps a space by ID and a key lookup', () => {
    const space = { spaceId: SPACE_ID, key: 'QS', name: 'Quality System', homepageId: '98310' };
    expect(parsed(spaceSchema.safeParse(v2Space()))).toEqual(space);
    expect(parsed(spacesByKeySchema.safeParse(v2List([v2Space()])))).toEqual({
      results: [space],
    });
    expect(parsed(spaceSchema.safeParse(v2Space({ homepageId: null })))).not.toHaveProperty(
      'homepageId',
    );
  });
});

describe('contentSearchSchema', () => {
  it('maps hits to summaries without body or excerpt and normalizes v1 IDs and times', () => {
    const data = parsed(contentSearchSchema.safeParse(v2List([v1Hit('101')], 'n1')));
    expect(data).toEqual({
      items: [
        {
          pageId: '101',
          title: 'Page 101',
          status: 'current',
          spaceId: SPACE_ID,
          spaceKey: 'QS',
          version: 3,
          lastModifiedAt: '2026-12-03T09:00:00.000Z',
          webPath: '/spaces/QS/pages/101',
          webUrl: `${SITE_BASE}/spaces/QS/pages/101`,
        },
      ],
      nextCursor: 'n1',
    });
  });

  it('drops hits that are not pages and keeps minimal hits', () => {
    const minimal = { id: '7', type: 'page', status: 'archived', title: 'Seven' };
    const data = parsed(
      contentSearchSchema.safeParse(v2List([v1Hit('5', { type: 'blogpost' }), minimal])),
    );
    expect(data.items).toEqual([{ pageId: '7', title: 'Seven', status: 'archived' }]);
  });
});
