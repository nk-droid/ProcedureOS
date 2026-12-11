import { describe, expect, it } from 'vitest';
import { DEFAULT_JSON_LIMITS, checkJson, jsonLimits } from './json-guard.js';

const nest = (depth: number): unknown => {
  let value: unknown = 'leaf';
  for (let i = 0; i < depth; i += 1) value = i % 2 === 0 ? { a: value } : [value];
  return value;
};

describe('checkJson (S02-DR-141)', () => {
  it('accepts depth 32 and rejects depth 33 as PAYLOAD_TOO_LARGE', () => {
    expect(checkJson(nest(32))).toBeNull();
    expect(checkJson(nest(33))).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('survives hostile nesting without recursion', () => {
    expect(checkJson(nest(100_000))).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('limits array length, with a schema override capped at 10,000', () => {
    expect(checkJson({ items: new Array(1_000).fill(0) })).toBeNull();
    expect(checkJson({ items: new Array(1_001).fill(0) })).toEqual({
      code: 'TOO_BIG',
      path: ['items'],
    });
    const raised = jsonLimits({ maxArrayItems: 50_000 });
    expect(raised.maxArrayItems).toBe(10_000);
    expect(checkJson({ items: new Array(10_000).fill(0) }, raised)).toBeNull();
    expect(checkJson({ items: new Array(10_001).fill(0) }, raised)).toMatchObject({
      code: 'TOO_BIG',
    });
  });

  it('limits string size in UTF-8 bytes, keys included', () => {
    const max = DEFAULT_JSON_LIMITS.maxStringBytes;
    expect(checkJson({ s: 'x'.repeat(max) })).toBeNull();
    expect(checkJson({ list: ['ok', 'x'.repeat(max + 1)] })).toEqual({
      code: 'TOO_BIG',
      path: ['list', 1],
    });
    expect(checkJson({ s: 'é'.repeat(max / 2 + 1) })).toMatchObject({ code: 'TOO_BIG' });
    expect(checkJson({ ['k'.repeat(max + 1)]: 1 })).toEqual({ code: 'TOO_BIG', path: [] });
    expect(jsonLimits({ maxStringBytes: 10 }).maxStringBytes).toBe(10);
  });

  it('rejects __proto__ and constructor.prototype keys anywhere', () => {
    const parse = (text: string): unknown => JSON.parse(text) as unknown;
    expect(checkJson(parse('{"payload":{"x":[{"__proto__":{"admin":true}}]}}'))).toEqual({
      code: 'PROTOTYPE_POLLUTION',
      path: ['payload', 'x', 0, '__proto__'],
    });
    expect(checkJson(parse('{"constructor":{"prototype":{"admin":true}}}'))).toEqual({
      code: 'PROTOTYPE_POLLUTION',
      path: ['constructor'],
    });
    expect(checkJson(parse('{"constructor":"a name","prototype":1}'))).toBeNull();
    expect(checkJson(parse('{"constructor":{"name":"x"}}'))).toBeNull();
  });

  it('reports the first violation in document order', () => {
    expect(checkJson({ a: new Array(1_001).fill(0), b: 'x'.repeat(70_000) })).toMatchObject({
      path: ['a'],
    });
  });

  it('accepts scalars and empty containers', () => {
    for (const value of [null, 1, true, 'x', [], {}]) expect(checkJson(value)).toBeNull();
  });
});
