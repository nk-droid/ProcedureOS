/**
 * Hand-written Confluence responses in the shapes `src/confluence/schemas.ts` assumes. They are
 * not recordings: SPK-03 fixtures replace them once captured. IDs, accounts and the site are
 * placeholders.
 */

export const PAGE_ID = '163842';
export const SPACE_ID = '98306';
export const SPACE_KEY = 'QS';
export const SITE_BASE = 'https://site.example/wiki';
export const WEB_PATH = `/spaces/${SPACE_KEY}/pages/${PAGE_ID}/QS-7.1`;

export const ADF_VALUE = '{"type":"doc","version":1,"content":[{"type":"paragraph"}]}';
export const STORAGE_VALUE = '<h1>QS-7.1</h1><p>Calibrate torque wrenches monthly.</p>';

type Json = Readonly<Record<string, unknown>>;

/** A v2 page; `body` holds whichever representations the test asks for. */
export function v2Page(overrides: Json = {}): Json {
  return {
    id: PAGE_ID,
    status: 'current',
    title: 'QS-7.1 Torque wrench calibration',
    spaceId: SPACE_ID,
    parentId: '98310',
    parentType: 'page',
    position: 4,
    authorId: 'acc-author',
    ownerId: 'acc-author',
    createdAt: '2026-11-02T08:00:00.000Z',
    version: {
      number: 7,
      message: 'Clause 3 tightened',
      minorEdit: false,
      authorId: 'acc-editor',
      createdAt: '2026-12-01T09:30:00.000Z',
    },
    body: {},
    _links: {
      webui: WEB_PATH,
      editui: `/pages/resumedraft.action?draftId=${PAGE_ID}`,
      tinyui: '/x/AoAC',
      base: SITE_BASE,
    },
    ...overrides,
  };
}

export const withBody = (format: 'atlas_doc_format' | 'storage', value: string): Json => ({
  body: { [format]: { representation: format, value } },
});

export function v2Version(number: number): Json {
  return {
    number,
    message: `edit ${String(number)}`,
    minorEdit: number % 2 === 0,
    authorId: `acc-${String(number)}`,
    createdAt: `2026-12-${String(number).padStart(2, '0')}T10:00:00.000Z`,
    page: { id: PAGE_ID, title: 'QS-7.1 Torque wrench calibration' },
  };
}

/** A v2 list response; `cursor` adds a `_links.next` that names it. */
export function v2List(
  results: readonly unknown[],
  cursor?: string,
  path = '/wiki/api/v2/x',
): Json {
  return {
    results,
    _links:
      cursor === undefined
        ? { base: SITE_BASE }
        : { next: `${path}?cursor=${encodeURIComponent(cursor)}&limit=25`, base: SITE_BASE },
  };
}

export function v2Space(overrides: Json = {}): Json {
  return {
    id: SPACE_ID,
    key: SPACE_KEY,
    name: 'Quality System',
    type: 'global',
    status: 'current',
    homepageId: '98310',
    description: { plain: { value: 'not used' } },
    _links: { webui: `/spaces/${SPACE_KEY}` },
    ...overrides,
  };
}

/** A v1 content search hit with `expand=space,version`. */
export function v1Hit(pageId: string, overrides: Json = {}): Json {
  return {
    id: pageId,
    type: 'page',
    status: 'current',
    title: `Page ${pageId}`,
    space: { id: Number(SPACE_ID), key: SPACE_KEY, name: 'Quality System' },
    version: { number: 3, when: '2026-12-03T10:00:00.000+01:00', minorEdit: false },
    body: { storage: { value: '<p>never returned</p>' } },
    excerpt: 'never returned',
    _links: { webui: `/spaces/${SPACE_KEY}/pages/${pageId}`, self: `/rest/api/content/${pageId}` },
    ...overrides,
  };
}
