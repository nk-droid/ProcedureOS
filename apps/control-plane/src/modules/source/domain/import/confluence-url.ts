import { CONFLUENCE_PAGE_ID_PATTERN, SOURCE_FIELD_ERROR_CODES } from '@procedureos/contracts';

export type ParsedConfluenceUrl =
  | { readonly ok: true; readonly pageId: string }
  | {
      readonly ok: false;
      readonly code:
        | typeof SOURCE_FIELD_ERROR_CODES.SOURCE_URL_FOREIGN_SITE
        | typeof SOURCE_FIELD_ERROR_CODES.SOURCE_URL_UNSUPPORTED;
    };

const FOREIGN = { ok: false, code: SOURCE_FIELD_ERROR_CODES.SOURCE_URL_FOREIGN_SITE } as const;
const UNSUPPORTED = { ok: false, code: SOURCE_FIELD_ERROR_CODES.SOURCE_URL_UNSUPPORTED } as const;

/** `/wiki/spaces/{key}/pages/{id}` with an optional title slug after it. */
const SPACE_PAGE_PATH = /^\/wiki\/spaces\/[^/]{1,255}\/pages\/([0-9]{1,20})(?:\/[^/]*)?\/?$/;

/** The host of the tenant's site URL, lower-cased; `null` when it is unknown or not https. */
export function siteHostOf(siteUrl: string | null): string | null {
  if (siteUrl === null) return null;
  try {
    const url = new URL(siteUrl);
    return url.protocol === 'https:' && url.port === '' ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * The page ID of a Confluence page URL on the tenant's own site (S04-DR-002). The URL is parsed,
 * never fetched (SSRF, S04 design §6): any other host, or a site the tenant has not recorded, is
 * `SOURCE_URL_FOREIGN_SITE`; a URL that is not an https page link on the site (tiny links,
 * credentials, other paths) is `SOURCE_URL_UNSUPPORTED`. The host check comes first, so a foreign
 * URL is refused whatever its path.
 */
export function parseConfluenceUrl(raw: string, siteHost: string | null): ParsedConfluenceUrl {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return UNSUPPORTED;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return UNSUPPORTED;
  if (siteHost === null || url.hostname.toLowerCase() !== siteHost) return FOREIGN;
  if (url.protocol !== 'https:' || url.port !== '') return UNSUPPORTED;
  if (url.username !== '' || url.password !== '') return UNSUPPORTED;

  const spacePage = SPACE_PAGE_PATH.exec(url.pathname)?.[1];
  if (spacePage !== undefined) return { ok: true, pageId: spacePage };
  if (url.pathname === '/wiki/pages/viewpage.action') {
    const ids = url.searchParams.getAll('pageId');
    const pageId = ids[0];
    if (ids.length === 1 && pageId !== undefined && CONFLUENCE_PAGE_ID_PATTERN.test(pageId)) {
      return { ok: true, pageId };
    }
  }
  return UNSUPPORTED;
}
