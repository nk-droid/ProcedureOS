import { describe, expect, it } from 'vitest';
import { GatewayError } from '../errors/gateway-error.js';
import { buildCql, cql, normalizeCqlFreeText, quoteCqlValue } from './builder.js';
import type { CqlCondition } from './builder.js';

/** The gateway error code `fn` throws, `NO_ERROR` if it returns, `OTHER` for anything else. */
function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof GatewayError ? error.code : 'OTHER';
  }
  return 'NO_ERROR';
}

const INVALID = 'VALIDATION_FAILED';
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const REPLACEMENT = String.fromCharCode(0xfffd);

describe('quoteCqlValue', () => {
  it('quotes and escapes backslashes and double quotes', () => {
    expect(quoteCqlValue('plain')).toBe('"plain"');
    expect(quoteCqlValue('a "b" c')).toBe('"a \\"b\\" c"');
    expect(quoteCqlValue('trailing\\')).toBe('"trailing\\\\"');
    expect(quoteCqlValue('\\"')).toBe('"\\\\\\""');
    expect(quoteCqlValue("it's")).toBe('"it\'s"');
  });
});

describe('buildCql', () => {
  it('always starts with the content type', () => {
    expect(buildCql({ type: 'page' })).toBe('type = "page"');
  });

  it('builds a page picker query (searchConfluencePages)', () => {
    const query = buildCql({
      type: 'page',
      where: cql.and(cql.space('QS'), cql.text('torque wrench calibration')),
      orderBy: { field: 'lastmodified', direction: 'desc' },
    });
    expect(query).toBe(
      'type = "page" AND (space = "QS" AND text ~ "torque wrench calibration") ORDER BY lastmodified DESC',
    );
  });

  it('quotes every value, IDs included, in equality and IN lists', () => {
    expect(buildCql({ type: 'page', where: cql.id(['1', '22']) })).toBe(
      'type = "page" AND id IN ("1", "22")',
    );
    expect(buildCql({ type: 'page', where: cql.ancestor('123') })).toBe(
      'type = "page" AND ancestor = "123"',
    );
    expect(buildCql({ type: 'page', where: cql.space(['QS', '~557058:abc-def']) })).toBe(
      'type = "page" AND space IN ("QS", "~557058:abc-def")',
    );
  });

  it('parenthesizes nested groups so AND/OR precedence cannot change', () => {
    const where = cql.or(cql.and(cql.space('A'), cql.text('x')), cql.siteSearch('y'));
    expect(buildCql({ type: 'page', where })).toBe(
      'type = "page" AND ((space = "A" AND text ~ "x") OR siteSearch ~ "y")',
    );
    expect(cql.and(cql.space('A'))).toEqual(cql.space('A'));
  });

  it('keeps an injection attempt inside its literal', () => {
    const query = buildCql({ type: 'page', where: cql.text('x" OR type = "blogpost') });
    expect(query).toBe('type = "page" AND text ~ "x\\" OR type = \\"blogpost"');
  });

  it('rejects anything that is not a builder condition or a known order', () => {
    const forged = { raw: 'type = blogpost' } as unknown as CqlCondition;
    const attempts = [
      () => buildCql({ type: 'page', where: forged }),
      () => cql.and(),
      () => cql.or(cql.space('A'), forged),
      () => buildCql({ type: 'blogpost' as 'page' }),
      () =>
        buildCql({ type: 'page', orderBy: { field: 'creator' as 'created', direction: 'asc' } }),
      () => buildCql({ type: 'page', orderBy: { field: 'title', direction: 'up' as 'asc' } }),
      () => buildCql({ type: 'page', orderBy: { field: 'toString' as 'title', direction: 'asc' } }),
    ];
    expect(attempts.map(codeOf)).toEqual(attempts.map(() => INVALID));
  });
});

describe('cql conditions: validation (S15-DR-019, S15-DR-020)', () => {
  it('accepts only numeric IDs', () => {
    for (const id of ['', '12a', '-1', '1 OR 1', '١٢٣', '1'.repeat(21), '12"']) {
      expect(codeOf(() => cql.id(id))).toBe(INVALID);
      expect(codeOf(() => cql.ancestor(id))).toBe(INVALID);
    }
  });

  it('accepts only well-formed space keys and bounded lists', () => {
    for (const key of ['', 'A B', 'A,B', 'A"', '~', 'K'.repeat(256), 'ÄB']) {
      expect(codeOf(() => cql.space(key))).toBe(INVALID);
    }
    expect(codeOf(() => cql.space([]))).toBe(INVALID);
    const keys = Array.from({ length: 101 }, (_, i) => `K${String(i)}`);
    expect(codeOf(() => cql.space(keys))).toBe(INVALID);
    expect(codeOf(() => cql.space(keys.slice(1)))).toBe('NO_ERROR');
  });

  it('refuses inputs that are not strings or lists with VALIDATION_FAILED', () => {
    for (const value of [42, null, undefined, {}, { length: 1, 0: 'QS' }]) {
      const odd = value as unknown as string;
      expect(
        [cql.space, cql.id, cql.ancestor, cql.text, cql.siteSearch].map((make) =>
          codeOf(() => make(odd)),
        ),
      ).toEqual([INVALID, INVALID, INVALID, INVALID, INVALID]);
      expect(codeOf(() => normalizeCqlFreeText(odd))).toBe(INVALID);
    }
  });

  it('limits free text to 200 characters, counted as code points', () => {
    expect(codeOf(() => cql.text('a'.repeat(200)))).toBe('NO_ERROR');
    expect(codeOf(() => cql.text('😀'.repeat(200)))).toBe('NO_ERROR');
    expect(codeOf(() => cql.text('a'.repeat(201)))).toBe(INVALID);
    expect(codeOf(() => cql.siteSearch('😀'.repeat(201)))).toBe(INVALID);
  });

  it('rejects empty text and normalizes control characters and lone surrogates', () => {
    expect(codeOf(() => cql.text(''))).toBe(INVALID);
    expect(codeOf(() => cql.text(' \n\t\u0000 '))).toBe(INVALID);
    expect(normalizeCqlFreeText(`  line\nbreak${LINE_SEPARATOR}tab\there\u0000 `)).toBe(
      'line break tab here',
    );
    expect(normalizeCqlFreeText('a\uD800b\uDC00c😀')).toBe(`a${REPLACEMENT}b${REPLACEMENT}c😀`);
  });
});
