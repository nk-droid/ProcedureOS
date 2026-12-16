import { describe, expect, it } from 'vitest';
import { LineIndex, SourceMap } from '../../src/parse/source-map.js';

describe('LineIndex', () => {
  it('counts LF, CRLF and lone CR as line ends, with 1-based UTF-16 columns', () => {
    const lines = new LineIndex('ab\ncd\r\nef\rg😀h');
    expect(lines.lineCount).toBe(4);
    expect(lines.position(0)).toEqual({ offset: 0, line: 1, column: 1 });
    expect(lines.position(3)).toEqual({ offset: 3, line: 2, column: 1 });
    expect(lines.position(5)).toEqual({ offset: 5, line: 2, column: 3 });
    expect(lines.position(7)).toEqual({ offset: 7, line: 3, column: 1 });
    expect(lines.position(10)).toEqual({ offset: 10, line: 4, column: 1 });
    // The astral character occupies two code units: "h" is at column 4.
    expect(lines.position(13)).toEqual({ offset: 13, line: 4, column: 4 });
  });

  it('clamps offsets and never inverts a range', () => {
    const lines = new LineIndex('abc');
    expect(lines.position(-5)).toEqual({ offset: 0, line: 1, column: 1 });
    expect(lines.position(99)).toEqual({ offset: 3, line: 1, column: 4 });
    expect(lines.range(2, 1).end.offset).toBe(2);
  });
});

describe('SourceMap', () => {
  const lines = new LineIndex('{"a": {"b": [1]}}');
  const map = new SourceMap(
    lines,
    new Map([
      ['', { valueStart: 0, valueEnd: 17, keyStart: -1, keyEnd: -1 }],
      ['/a', { valueStart: 6, valueEnd: 16, keyStart: 1, keyEnd: 4 }],
      ['/a/b', { valueStart: 12, valueEnd: 15, keyStart: 7, keyEnd: 10 }],
      ['/a/b/0', { valueStart: 13, valueEnd: 14, keyStart: -1, keyEnd: -1 }],
    ]),
  );

  it('maps exact pointers to value and key ranges', () => {
    expect(map.size).toBe(4);
    expect(map.pointers()).toEqual(['', '/a', '/a/b', '/a/b/0']);
    expect(map.valueRange('/a/b/0')?.start.column).toBe(14);
    expect(map.keyRange('/a')?.start.column).toBe(2);
    expect(map.keyRange('/a/b/0')).toBeNull();
    expect(map.keyRange('')).toBeNull();
  });

  it('falls back from key to value, and from missing pointers to the nearest ancestor key', () => {
    expect(map.resolve('/a/b/0', 'key')).toEqual({ pointer: '/a/b/0', range: lines.range(13, 14) });
    expect(map.resolve('/a/b/7/name')).toEqual({ pointer: '/a/b', range: lines.range(7, 10) });
    expect(map.resolve('/z')).toEqual({ pointer: '', range: lines.range(0, 17) });
    expect(new SourceMap(lines, new Map()).resolveRange('/a')).toBeNull();
  });
});
