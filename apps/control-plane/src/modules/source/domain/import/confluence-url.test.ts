import { describe, expect, it } from 'vitest';
import { parseConfluenceUrl, siteHostOf } from './confluence-url.js';

const SITE = 'https://your-site.atlassian.net';
const HOST = 'your-site.atlassian.net';

describe('parseConfluenceUrl (S04-DR-002)', () => {
  it.each([
    [`${SITE}/wiki/spaces/QA/pages/10001`, '10001'],
    [`${SITE}/wiki/spaces/QA/pages/10001/`, '10001'],
    [`${SITE}/wiki/spaces/QA/pages/10001/SOP+SQ-001+Weld+Inspection`, '10001'],
    [`${SITE}/wiki/spaces/QA/pages/10001/Title?focusedCommentId=5#anchor`, '10001'],
    [`  https://YOUR-SITE.atlassian.net/wiki/spaces/QA/pages/42  `, '42'],
    [`${SITE}/wiki/pages/viewpage.action?pageId=777`, '777'],
  ])('reads the page ID of %s', (url, pageId) => {
    expect(parseConfluenceUrl(url, HOST)).toEqual({ ok: true, pageId });
  });

  it.each([
    'https://other-site.atlassian.net/wiki/spaces/QA/pages/10001',
    'https://your-site.atlassian.net.evil.example/wiki/spaces/QA/pages/10001',
    'http://other-site.atlassian.net/wiki/spaces/QA/pages/10001',
    'https://169.254.169.254/wiki/spaces/QA/pages/1',
  ])('refuses a foreign site: %s', (url) => {
    expect(parseConfluenceUrl(url, HOST)).toEqual({
      ok: false,
      code: 'CUSTOM:SOURCE_URL_FOREIGN_SITE',
    });
  });

  it('treats an unknown site as foreign', () => {
    expect(parseConfluenceUrl(`${SITE}/wiki/spaces/QA/pages/1`, null)).toEqual({
      ok: false,
      code: 'CUSTOM:SOURCE_URL_FOREIGN_SITE',
    });
  });

  it.each([
    'not a url',
    'ftp://your-site.atlassian.net/wiki/spaces/QA/pages/1',
    `http://${HOST}/wiki/spaces/QA/pages/1`,
    `https://${HOST}:8443/wiki/spaces/QA/pages/1`,
    `https://user:secret@${HOST}/wiki/spaces/QA/pages/1`,
    `${SITE}/wiki/x/AbCdEf`,
    `${SITE}/wiki/spaces/QA/overview`,
    `${SITE}/wiki/spaces/QA/pages/abc`,
    `${SITE}/wiki/spaces/QA/pages/123456789012345678901`,
    `${SITE}/wiki/pages/viewpage.action?pageId=1&pageId=2`,
    `${SITE}/wiki/pages/viewpage.action?pageId=x1`,
    `${SITE}/browse/QR-101`,
  ])('refuses an unsupported URL: %s', (url) => {
    expect(parseConfluenceUrl(url, HOST)).toEqual({
      ok: false,
      code: 'CUSTOM:SOURCE_URL_UNSUPPORTED',
    });
  });
});

describe('siteHostOf', () => {
  it('reads an https site host', () => {
    expect(siteHostOf('https://Your-Site.atlassian.net/')).toBe(HOST);
  });

  it.each([null, 'http://your-site.atlassian.net', 'https://h.example:8443', 'nope'])(
    'has no host for %s',
    (url) => {
      expect(siteHostOf(url)).toBeNull();
    },
  );
});
