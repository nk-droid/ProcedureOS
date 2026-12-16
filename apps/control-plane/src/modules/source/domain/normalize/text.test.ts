import { describe, expect, it } from 'vitest';
import { looseText, normalizeText } from './text.js';

/** T04-005: text normalization (S04-DR-021) and the loose form behind `looseHash` (S04-DR-036). */
describe('normalizeText', () => {
  it.each([
    ['  a \t\n b  ', 'a b'],
    ['a\u00a0\u00a0b', 'a b'],
    ['a\u200bb\u200c\u200dc\ufeff', 'abc'],
    ['e\u0301', 'é'],
    ['\u1100\u1161\u11a8', '각'],
    ['Case, Punctuation!', 'Case, Punctuation!'],
    ['x\uD800y', 'x�y'],
    ['\u3000\u2028', ''],
  ])('%j → %j', (raw, expected) => {
    expect(normalizeText(raw).text).toBe(expected);
  });

  it('remaps marks across removed and composed characters', () => {
    const raw = '  He\u200bllo   wo\u0301rld ';
    const { text, marks } = normalizeText(raw, [
      { start: 2, end: 8, kind: 'STRONG' },
      { start: 11, end: 17, kind: 'LINK', href: 'https://example.invalid' },
    ]);
    expect(text).toBe('Hello wórld');
    expect(marks).toEqual([
      { start: 0, end: 5, kind: 'STRONG' },
      { start: 6, end: 11, kind: 'LINK', href: 'https://example.invalid' },
    ]);
  });

  it('trims marks to text and drops marks over whitespace only', () => {
    const { marks } = normalizeText('a   b', [
      { start: 1, end: 4, kind: 'EM' },
      { start: 0, end: 3, kind: 'CODE' },
    ]);
    expect(marks).toEqual([{ start: 0, end: 1, kind: 'CODE' }]);
  });
});

describe('looseText', () => {
  it('ignores case, punctuation and whitespace, and recomposes what a removed space split', () => {
    expect(looseText('Hello, World!')).toBe(looseText('hello world'));
    expect(looseText(normalizeText('cafe\u0301').text)).toBe(
      looseText(normalizeText('cafe \u0301').text),
    );
  });
});
