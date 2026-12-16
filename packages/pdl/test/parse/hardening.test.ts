import { describe, expect, it } from 'vitest';
import { PARSE_LIMITS } from '../../src/common/limits.js';
import { codes, hashOf, parse, plain, valueOf, where } from './support.js';

const MiB = PARSE_LIMITS.maxBytes;

describe('S06-AC-005: alias, duplicate key, tag and __proto__', () => {
  it('rejects anchors (at the anchored node) and aliases without expanding them', () => {
    const result = parse('base: &base 1\ncopy: *base\n');
    expect(where(result)).toEqual([
      ['YAML_ALIAS_FORBIDDEN', 1, 13],
      ['YAML_ALIAS_FORBIDDEN', 2, 7],
    ]);
    expect(result.diagnostics.map((d) => d.params['name'])).toEqual(['&base', '*base']);
  });

  it('rejects duplicate keys at the second occurrence', () => {
    const result = parse('a: 1\nb:\n  c: 1\n  c: 2\na: 3\n');
    expect(result.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['YAML_DUPLICATE_KEY', '/a'],
      ['YAML_DUPLICATE_KEY', '/b/c'],
    ]);
    expect(where(result)).toEqual([
      ['YAML_DUPLICATE_KEY', 5, 1],
      ['YAML_DUPLICATE_KEY', 4, 3],
    ]);
  });

  it('rejects explicit tags, including !!js/function, without a duplicate warning', () => {
    const result = parse('run: !!js/function "function () { return 1 }"\n');
    expect(codes(result)).toEqual(['YAML_TAG_FORBIDDEN']);
    expect(result.diagnostics[0]?.params).toEqual({ tag: '!!js/function' });
    expect(result.diagnostics[0]?.location.pointer).toBe('/run');
  });

  it.each([
    ['core scalar tag', 'a: !!str 123\n', '!!str'],
    ['local tag', 'a: !custom 1\n', '!custom'],
    ['collection tag', 'a: !!map {b: 1}\n', '!!map'],
    ['set tag', 'a: !!set {b: null}\n', '!!set'],
    ['key tag', '!!str k: 1\n', '!!str'],
  ])('rejects a %s', (_name, text, tag) => {
    const result = parse(text);
    expect(codes(result)).toEqual(['YAML_TAG_FORBIDDEN']);
    expect(result.diagnostics[0]?.params['tag']).toBe(tag);
  });

  it.each([
    ['YAML __proto__', '__proto__:\n  polluted: true\n'],
    ['YAML quoted __proto__', '"__proto__": {polluted: true}\n'],
    ['YAML nested constructor', 'a:\n  constructor:\n    prototype:\n      polluted: true\n'],
    ['JSON __proto__', '{"__proto__": {"polluted": true}}'],
    ['JSON escaped __proto__', '{"\\u005f_proto__": {"polluted": true}}'],
    ['JSON prototype', '{"a": [{"prototype": {"polluted": true}}]}'],
  ])('rejects %s and modifies no prototype', (_name, text) => {
    const result = parse(text);
    expect(codes(result)).toEqual(['FORBIDDEN_KEY']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  });

  it('reports all four in one document', () => {
    const text = [
      'defaults: &d {x: 1}',
      'copy: *d',
      'name: a',
      'name: b',
      'hook: !!js/function "f"',
      '__proto__: {polluted: true}',
      '',
    ].join('\n');
    expect(new Set(codes(parse(text)))).toEqual(
      new Set([
        'YAML_ALIAS_FORBIDDEN',
        'YAML_DUPLICATE_KEY',
        'YAML_TAG_FORBIDDEN',
        'FORBIDDEN_KEY',
      ]),
    );
  });

  it('rejects the << merge key with or without an alias', () => {
    const merged = parse('base: &b {x: 1}\nchild:\n  <<: *b\n  y: 2\n');
    expect(merged.diagnostics.map((d) => [d.code, d.params['construct']])).toEqual([
      ['YAML_ALIAS_FORBIDDEN', 'anchor'],
      ['YAML_ALIAS_FORBIDDEN', 'merge key'],
    ]);
    expect(where(parse('child:\n  <<: {x: 1}\n'))).toEqual([['YAML_ALIAS_FORBIDDEN', 2, 3]]);
  });

  it('defuses a billion-laughs document: aliases are reported, never expanded', () => {
    const lines = ['lol0: &lol0 "lol"'];
    for (let i = 1; i <= 9; i++) {
      const refs = Array.from({ length: 10 }, () => `*lol${String(i - 1)}`).join(', ');
      lines.push(`lol${String(i)}: &lol${String(i)} [${refs}]`);
    }
    const started = process.hrtime.bigint();
    const result = parse(`${lines.join('\n')}\n`);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    expect(result.ok).toBe(false);
    expect(new Set(codes(result))).toEqual(new Set(['YAML_ALIAS_FORBIDDEN']));
    expect(result.diagnostics).toHaveLength(10 + 90);
    // Expansion would build 10^9 nodes; the bound only has to separate that from linear work.
    expect(elapsedMs).toBeLessThan(10_000);
  });
});

describe('size, depth and node limits (S06-DR-001, S06-DR-002)', () => {
  it('accepts exactly 1 MiB and rejects 1 MiB + 1 byte', () => {
    const fill = (bytes: number) => `a: "${'x'.repeat(bytes - 6)}"\n`;
    expect(fill(MiB)).toHaveLength(MiB);
    expect(parse(fill(MiB)).ok).toBe(true);
    const over = parse(fill(MiB + 1));
    expect(where(over)).toEqual([['DOCUMENT_TOO_LARGE', 1, 1]]);
    expect(over.diagnostics[0]?.params).toEqual({ limit: MiB, unit: 'bytes' });
  });

  it('measures UTF-8 bytes, not UTF-16 units', () => {
    const text = `a: "${'é'.repeat(MiB / 2)}"\n`;
    expect(text.length).toBeLessThan(MiB);
    expect(codes(parse(text))).toEqual(['DOCUMENT_TOO_LARGE']);
  });

  it.each([
    ['YAML flow', (n: number) => `${'['.repeat(n)}${']'.repeat(n)}`],
    ['JSON', (n: number) => `{"a": ${'['.repeat(n - 1)}${']'.repeat(n - 1)}}`],
    [
      'YAML block',
      (n: number) =>
        `${Array.from({ length: n }, (_, i) => `${' '.repeat(i)}k${String(i)}:`).join('\n')} 1\n`,
    ],
  ])('accepts 64 levels and rejects 65 (%s)', (_name, nest) => {
    expect(parse(nest(64)).ok).toBe(true);
    const deep = parse(nest(65));
    expect(codes(deep)).toEqual(['DOCUMENT_TOO_DEEP']);
    expect(deep.diagnostics[0]?.params).toEqual({ limit: 64 });
  });

  it.each([
    ['YAML', (n: number) => '['.repeat(n)],
    ['JSON', (n: number) => `{"a":${'['.repeat(n)}`],
  ])('stops pathological nesting early (%s, 200,000 levels)', (_name, nest) => {
    const result = parse(nest(200_000));
    expect(codes(result)).toEqual(['DOCUMENT_TOO_DEEP']);
  });

  it.each([
    ['YAML', (n: number) => `[${Array.from({ length: n }, () => '0').join(',')}]`],
    ['JSON', (n: number) => `{"a":[${Array.from({ length: n }, () => '0').join(',')}]}`],
  ])('counts nodes and rejects more than 200,000 (%s)', (name, list) => {
    // Root + list (+ key "a" + its object for JSON) + items.
    const overhead = name === 'YAML' ? 1 : 3;
    expect(parse(list(PARSE_LIMITS.maxNodes - overhead)).ok).toBe(true);
    const result = parse(list(PARSE_LIMITS.maxNodes - overhead + 1));
    expect(codes(result)).toEqual(['DOCUMENT_TOO_LARGE']);
    expect(result.diagnostics[0]?.params).toEqual({
      limit: PARSE_LIMITS.maxNodes,
      unit: 'nodes',
    });
    // Composing 200,000 YAML nodes takes seconds on a loaded CI runner (see vitest.config.ts).
  });
});

describe('values without a JSON form', () => {
  it.each([
    ['YAML .inf', 'a: .inf\n'],
    ['YAML -.inf', 'a: -.Inf\n'],
    ['YAML .nan', 'a: .nan\n'],
    ['JSON overflow', '{"a": 1e400}'],
    ['YAML lone surrogate', 'a: "\\ud800"\n'],
    ['JSON lone surrogate', '{"a": "\\udc00"}'],
  ])('rejects %s at the value', (_name, text) => {
    const result = parse(text);
    expect(codes(result)).toEqual(['PDL_PARSE_ERROR']);
    expect(result.diagnostics[0]?.location.pointer).toBe('/a');
  });

  it('rejects a key with a lone surrogate', () => {
    expect(codes(parse('{"\\ud800": 1}'))).toEqual(['PDL_PARSE_ERROR']);
    expect(codes(parse('"\\ud800": 1\n'))).toEqual(['PDL_PARSE_ERROR']);
  });

  it('keeps a valid surrogate pair', () => {
    expect(plain(valueOf(parse('{"a": "\\ud83d\\ude00"}')))).toEqual({ a: '😀' });
  });

  it('reads integers beyond 2^53 the same way in YAML and JSON', () => {
    const yaml = parse('a: 12345678901234567890\n');
    const json = parse('{"a": 12345678901234567890}');
    expect(valueOf(yaml)).toEqual(valueOf(json));
    expect(hashOf(yaml)).toBe(hashOf(json));
  });
});
