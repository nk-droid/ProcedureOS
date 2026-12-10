import { describe, expect, it } from 'vitest';
import { zSafeText } from './index.js';

describe('zSafeText', () => {
  const reason = zSafeText(500, { min: 10 });

  it('keeps ordinary text, tabs and newlines', () => {
    expect(reason.parse('Line one\n\tLine two\r\nDone.')).toBe('Line one\n\tLine two\r\nDone.');
  });

  it('normalizes to NFC', () => {
    expect(zSafeText(20).parse('Café au lait')).toBe('Café au lait');
  });

  it.each([
    ['NUL', 'abc\u0000defghij'],
    ['escape (terminal injection)', 'abc\u001b[31mdefghij'],
    ['DEL', 'abcdefghij\u007f'],
    ['C1 next line', 'abcdefghij\u0085'],
    ['vertical tab', 'abcdefghij\u000b'],
    ['unpaired high surrogate', 'abcdefghij\uD800'],
    ['unpaired low surrogate', '\uDC00abcdefghij'],
  ])('rejects %s', (_label, value) => {
    expect(reason.safeParse(value).success).toBe(false);
  });

  it('keeps paired surrogates (emoji)', () => {
    expect(reason.parse('Shipped 🚀 on time.')).toBe('Shipped 🚀 on time.');
  });

  it('enforces min and max, including after normalization', () => {
    expect(reason.safeParse('too short').success).toBe(false);
    expect(reason.safeParse('x'.repeat(501)).success).toBe(false);
    // U+0958 is a composition exclusion: NFC expands it to two code units.
    expect(zSafeText(3).safeParse('क़क़').success).toBe(false);
  });
});
