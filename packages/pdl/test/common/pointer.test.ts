import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  appendPointer,
  escapePointerToken,
  formatPointer,
  isPointer,
  parentPointer,
  parsePointer,
  unescapePointerToken,
} from '../../src/common/pointer.js';

describe('JSON Pointer (RFC 6901, S06-DR-004)', () => {
  it('escapes ~ before / and decodes ~1 before ~0', () => {
    expect(escapePointerToken('a/b~c')).toBe('a~1b~0c');
    expect(unescapePointerToken('a~1b~0c')).toBe('a/b~c');
    expect(unescapePointerToken('~01')).toBe('~1');
  });

  it('builds pointers for members and indexes', () => {
    expect(formatPointer([])).toBe('');
    expect(formatPointer(['steps', 0, 'a/b', ''])).toBe('/steps/0/a~1b/');
    expect(appendPointer('/x', 'm~n')).toBe('/x/m~0n');
  });

  it('matches the RFC 6901 §5 examples', () => {
    const cases: [string, string[]][] = [
      ['', []],
      ['/foo', ['foo']],
      ['/foo/0', ['foo', '0']],
      ['/', ['']],
      ['/a~1b', ['a/b']],
      ['/c%d', ['c%d']],
      ['/e^f', ['e^f']],
      ['/g|h', ['g|h']],
      ['/i\\j', ['i\\j']],
      ['/k"l', ['k"l']],
      ['/ ', [' ']],
      ['/m~0n', ['m~n']],
    ];
    for (const [pointer, tokens] of cases) expect(parsePointer(pointer)).toEqual(tokens);
  });

  it('rejects malformed pointers', () => {
    for (const bad of ['foo', '/a~', '/a~2', '#/a']) {
      expect(isPointer(bad)).toBe(false);
      expect(parsePointer(bad)).toBeNull();
    }
  });

  it('walks up to the root', () => {
    expect(parentPointer('/a/b~1c/0')).toBe('/a/b~1c');
    expect(parentPointer('/a')).toBe('');
    expect(parentPointer('')).toBeNull();
  });

  it('round-trips arbitrary tokens', () => {
    fc.assert(
      fc.property(fc.array(fc.string({ unit: 'binary' }), { maxLength: 6 }), (tokens) => {
        const pointer = formatPointer(tokens);
        expect(isPointer(pointer)).toBe(true);
        expect(parsePointer(pointer)).toEqual(tokens);
      }),
      { numRuns: 2_000 },
    );
  });
});
