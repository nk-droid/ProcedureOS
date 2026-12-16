import { describe, expect, it } from 'vitest';
import { codes, parse, plain, valueOf, where } from './support.js';

const json = (text: string) => parse(text, { format: 'json' });

describe('JSON tokenizer (RFC 8259, T06-004)', () => {
  it('decodes every escape and keeps numbers exact', () => {
    const value = valueOf(
      json(
        '{"s": "\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9\\uD83D\\uDE00", "n": [0, -0, 1E+2, 0.5, -12.5e-1]}',
      ),
    );
    expect(plain(value)).toEqual({ s: '"\\/\b\f\n\r\té😀', n: [0, 0, 100, 0.5, -1.25] });
    expect(Object.is((value as { n: number[] }).n[1], -0)).toBe(true);
  });

  it('parses empty containers and scalar roots', () => {
    expect(plain(valueOf(json('{"a": {}, "b": [], "c": [[]]}')))).toEqual({
      a: {},
      b: [],
      c: [[]],
    });
    expect(valueOf(json(' "text" '))).toBe('text');
    expect(valueOf(json('null'))).toBeNull();
    expect(json('{"a": {}}').sourceMap.valueRange('/a')?.end.offset).toBe(8);
  });

  it.each([
    ['trailing comma in object', '{"a": 1,}', 1, 9],
    ['trailing comma in array', '[1,]', 1, 4],
    ['leading zero', '{"a": 01}', 1, 8],
    ['unquoted key', '{a: 1}', 1, 2],
    ['single quotes', "{'a': 1}", 1, 2],
    ['comment', '{"a": 1 // c\n}', 1, 9],
    ['NaN literal', '{"a": NaN}', 1, 7],
    ['truncated literal', '{"a": tru}', 1, 7],
    ['unterminated string', '{"a": "x', 1, 7],
    ['raw control character', '{"a": "x\ty"}', 1, 9],
    ['invalid escape', '{"a": "\\x"}', 1, 8],
    ['short \\u escape', '{"a": "\\u12"}', 1, 8],
    ['missing colon', '{"a" 1}', 1, 6],
    ['missing comma', '{"a": 1 "b": 2}', 1, 9],
    ['bare minus', '{"a": -}', 1, 7],
    ['trailing data', '{"a": 1} {}', 1, 10],
    ['unclosed object', '{"a": [1, 2]\n', 2, 1],
    ['empty input', '', 1, 1],
  ])('reports exactly one PDL_PARSE_ERROR for %s', (_name, text, line, column) => {
    expect(where(json(text))).toEqual([['PDL_PARSE_ERROR', line, column]]);
  });

  it('reports every duplicate member and keeps parsing', () => {
    const result = json('{"a": 1, "a": 2, "b": {"c": 1, "c": [3]}, "a": 3}');
    expect(result.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['YAML_DUPLICATE_KEY', '/a'],
      ['YAML_DUPLICATE_KEY', '/a'],
      ['YAML_DUPLICATE_KEY', '/b/c'],
    ]);
    expect(result.sourceMap.valueRange('/a')?.start.column).toBe(7);
  });

  it('still checks the syntax inside a dropped member', () => {
    // Sorted by pointer (S06-DR-051): the syntax error has the root pointer.
    expect(codes(json('{"__proto__": {"x": [1, }}'))).toEqual(['PDL_PARSE_ERROR', 'FORBIDDEN_KEY']);
    expect(json('{"__proto__": {"x": [1]}, "y": 2}').sourceMap.pointers()).toEqual(['', '/y']);
  });
});
