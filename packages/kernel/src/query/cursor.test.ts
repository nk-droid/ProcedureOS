import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.js';
import { FixedClock } from '../testing/clock.js';
import { trustedContext } from '../testing/context.js';
import { CURSOR_TTL_SECONDS, CursorCodec, CursorError } from './cursor.js';
import type { CursorBinding, CursorKey, CursorProblem } from './cursor.js';

const key = (kid: string, fill: number): CursorKey => ({ kid, key: new Uint8Array(32).fill(fill) });
const keys = (...list: CursorKey[]) => new Secret<readonly CursorKey[]>(list);

const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const ctx = trustedContext();
const binding: CursorBinding = { query: 'listProcedures', ctx, params: { status: 'ACTIVE' } };
const codec = new CursorCodec(keys(key('k2', 2), key('k1', 1)), clock);

function problem(fn: () => unknown): CursorProblem | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(CursorError);
    return (error as CursorError).problem;
  }
}

describe('CursorCodec (S02-DR-036)', () => {
  it('round-trips the sort-key tuple, whatever the params key order', () => {
    const cursor = codec.encode(binding, ['Line clearance', 3, true, 'prc_1']);
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const reordered = { ...binding, params: { status: 'ACTIVE' } };
    expect(codec.decode(cursor, reordered)).toEqual(['Line clearance', 3, true, 'prc_1']);
  });

  it('carries no readable tenant, principal or params', () => {
    const cursor = codec.encode(binding, ['x']);
    const body = Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString('utf8');
    expect(body).not.toContain('account-0001');
    expect(body).not.toContain('ACTIVE');
  });

  it('refuses malformed and forged cursors as CURSOR_INVALID', () => {
    const cursor = codec.encode(binding, ['x']);
    const [body = '', mac = ''] = cursor.split('.');
    const forged = Buffer.from(
      Buffer.from(body, 'base64url').toString('utf8').replace('"x"', '"y"'),
    ).toString('base64url');
    for (const bad of [
      '',
      'abc',
      `${body}.`,
      `${body}.${mac}.x`,
      `${forged}.${mac}`,
      `!!.${mac}`,
    ]) {
      expect(problem(() => codec.decode(bad, binding))).toBe('CURSOR_INVALID');
    }
    const junk = Buffer.from('{"v":2}').toString('base64url');
    expect(problem(() => codec.decode(`${junk}.${mac}`, binding))).toBe('CURSOR_INVALID');
  });

  it('refuses a cursor from another query, tenant, principal or params as CURSOR_MISMATCH', () => {
    const cursor = codec.encode(binding, ['x']);
    const others: CursorBinding[] = [
      { ...binding, query: 'listRuns' },
      { ...binding, ctx: trustedContext({ tenantId: 'tnt_01JF0000000000000000000009' }) },
      { ...binding, ctx: trustedContext({ principal: { type: 'USER', accountId: 'other' } }) },
      { ...binding, params: { status: 'RETIRED' } },
    ];
    expect(others.map((other) => problem(() => codec.decode(cursor, other)))).toEqual([
      'CURSOR_MISMATCH',
      'CURSOR_MISMATCH',
      'CURSOR_MISMATCH',
      'CURSOR_MISMATCH',
    ]);
  });

  it('accepts the previous key, and refuses retired keys and old cursors as CURSOR_EXPIRED', () => {
    const old = new CursorCodec(keys(key('k1', 1)), clock).encode(binding, ['x']);
    expect(codec.decode(old, binding)).toEqual(['x']);
    const retired = new CursorCodec(keys(key('k0', 9)), clock).encode(binding, ['x']);
    expect(problem(() => codec.decode(retired, binding))).toBe('CURSOR_EXPIRED');

    const local = new FixedClock('2026-12-11T10:00:00.000Z');
    const aging = new CursorCodec(keys(key('k2', 2)), local);
    const cursor = aging.encode(binding, ['x']);
    local.advance(CURSOR_TTL_SECONDS * 1000);
    expect(aging.decode(cursor, binding)).toEqual(['x']);
    local.advance(1000);
    expect(problem(() => aging.decode(cursor, binding))).toBe('CURSOR_EXPIRED');
  });

  it('needs one or two keys', () => {
    expect(() => new CursorCodec(keys(), clock)).toThrow(RangeError);
    expect(() => new CursorCodec(keys(key('a', 1), key('b', 2), key('c', 3)), clock)).toThrow(
      RangeError,
    );
  });
});
