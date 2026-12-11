import { describe, expect, it } from 'vitest';
import { ID_PREFIXES, parseId } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { UlidGenerator, ulidTime } from './ulid-generator.js';

const ulidOf = (id: string) => id.slice(id.indexOf('_') + 1);
const T = Date.parse('2026-12-10T12:00:00.000Z');

describe('UlidGenerator', () => {
  it('produces 100,000 unique, prefix-correct, strictly increasing IDs (S02-AC-038)', () => {
    const ids = new UlidGenerator();
    const generated = Array.from({ length: 100_000 }, () => ids.next('run'));
    expect(new Set(generated).size).toBe(generated.length);
    expect(generated.filter((id) => !parseId(id, 'run').ok)).toEqual([]);
    const outOfOrder = generated.filter((id, i) => i > 0 && id <= (generated[i - 1] ?? ''));
    expect(outOfOrder).toEqual([]);
  });

  it('accepts every catalogued prefix and rejects unknown ones at runtime', () => {
    const ids = new UlidGenerator();
    for (const prefix of ID_PREFIXES) expect(parseId(ids.next(prefix), prefix).ok).toBe(true);
    expect(() => ids.next('zzz' as never)).toThrow(TypeError);
  });

  it('encodes the wall-clock time in the ULID', () => {
    const ids = new UlidGenerator({ nowMs: () => T });
    expect(ulidTime(ulidOf(ids.next('tnt')))).toBe(T);
    expect(ulidOf(new UlidGenerator({ nowMs: () => 0 }).next('tnt'))).toMatch(/^0{10}/);
  });

  it('stays increasing while the wall clock regresses', () => {
    const readings = [T, T + 10, T - 5_000, T - 4_000, T + 10, T + 11];
    let i = 0;
    const ids = new UlidGenerator({ nowMs: () => readings[i++] ?? T });
    const generated = readings.map(() => ids.next('cor'));
    expect([...generated].sort()).toEqual(generated);
    expect(generated.map((id) => ulidTime(ulidOf(id)))).toEqual([
      T,
      T + 10,
      T + 10,
      T + 10,
      T + 10,
      T + 11,
    ]);
  });

  it('moves to the next millisecond when the random part overflows', () => {
    const ids = new UlidGenerator({ nowMs: () => T, random: (n) => new Uint8Array(n).fill(0xff) });
    const generated = [ids.next('tnt'), ids.next('tnt'), ids.next('tnt')];
    expect(generated.map((id) => ulidTime(ulidOf(id)))).toEqual([T, T + 1, T + 2]);
    expect([...generated].sort()).toEqual(generated);
  });

  it('increments the random part within one millisecond', () => {
    const ids = new UlidGenerator({ nowMs: () => T, random: (n) => new Uint8Array(n) });
    expect(ulidOf(ids.next('tnt')).slice(10)).toBe('0000000000000000');
    expect(ulidOf(ids.next('tnt')).slice(10)).toBe('0000000000000001');
  });

  it('binds nextAt to the given instant', () => {
    const ids = new UlidGenerator({ nowMs: () => T });
    const at = '2026-01-02T03:04:05.678Z' as Instant;
    const first = ids.nextAt('obx', at);
    expect(ulidTime(ulidOf(first))).toBe(Date.parse(at));
    expect(parseId(first, 'obx').ok).toBe(true);
    // An earlier instant does not disturb the monotonic sequence of next().
    const a = ids.next('obx');
    const b = ids.nextAt('obx', new Date(T).toISOString() as Instant);
    const c = ids.next('obx');
    expect([a, b, c]).toEqual([...[a, b, c]].sort());
    expect(() => ids.nextAt('obx', '2026-01-02' as Instant)).toThrow(TypeError);
  });

  it('rejects timestamps outside the 48-bit range', () => {
    expect(() => new UlidGenerator({ nowMs: () => 2 ** 48 }).next('tnt')).toThrow(RangeError);
  });
});
