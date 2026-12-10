import { describe, expect, it } from 'vitest';
import { zJsonValue } from './index.js';

function nested(depth: number): unknown {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = { a: value };
  return value;
}

const ok = (value: unknown, options?: Parameters<typeof zJsonValue>[0]) =>
  zJsonValue(options).safeParse(value).success;

describe('zJsonValue', () => {
  it('accepts plain JSON data', () => {
    expect(ok({ a: [1, 'two', null, true, { b: -0.5 }] })).toBe(true);
    expect(ok('just a string')).toBe(true);
    expect(ok(null)).toBe(true);
  });

  it('allows depth 32 and rejects depth 33 by default', () => {
    expect(ok(nested(32))).toBe(true);
    expect(ok(nested(33))).toBe(false);
  });

  it('honours a smaller maxDepth and never exceeds 32', () => {
    expect(ok(nested(4), { maxDepth: 3 })).toBe(false);
    expect(ok(nested(3), { maxDepth: 3 })).toBe(true);
    expect(ok(nested(33), { maxDepth: 100 })).toBe(false);
  });

  it('limits the canonical UTF-8 size', () => {
    expect(ok({ s: 'é'.repeat(10) }, { maxBytes: 30 })).toBe(true);
    expect(ok({ s: 'é'.repeat(20) }, { maxBytes: 30 })).toBe(false);
  });

  it.each([
    ['undefined', undefined],
    ['an undefined member', { a: undefined }],
    ['NaN', Number.NaN],
    ['a Date', new Date(0)],
    ['a function', { f: () => 1 }],
    ['a lone surrogate', '\uD800'],
  ])('rejects %s', (_label, value) => {
    expect(ok(value)).toBe(false);
  });

  it('rejects prototype-pollution keys from parsed JSON', () => {
    expect(ok(JSON.parse('{"a":{"__proto__":{"admin":true}}}'))).toBe(false);
    expect(ok(JSON.parse('{"constructor":{"prototype":{"admin":true}}}'))).toBe(false);
    expect(ok(JSON.parse('{"constructor":"fine"}'))).toBe(true);
  });

  it('rejects cycles without overflowing the stack', () => {
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    expect(ok(cycle)).toBe(false);
  });
});
