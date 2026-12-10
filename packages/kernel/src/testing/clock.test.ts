import { describe, expect, it } from 'vitest';
import { FixedClock, SteppingClock } from './clock.js';

describe('FixedClock', () => {
  it('holds an instant until moved', () => {
    const clock = new FixedClock('2026-12-10T12:00:00.000Z');
    expect(clock.now()).toBe('2026-12-10T12:00:00.000Z');
    expect(clock.now()).toBe('2026-12-10T12:00:00.000Z');
    expect(clock.advance(1_500)).toBe('2026-12-10T12:00:01.500Z');
    clock.set('2027-01-01T00:00:00.000Z');
    expect(clock.now()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('rejects strings that are not instants', () => {
    expect(() => new FixedClock('2026-12-10')).toThrow(TypeError);
  });
});

describe('SteppingClock', () => {
  it('advances by the step on every read', () => {
    const clock = new SteppingClock('2026-12-10T12:00:00.000Z', 250);
    expect([clock.now(), clock.now(), clock.now()]).toEqual([
      '2026-12-10T12:00:00.000Z',
      '2026-12-10T12:00:00.250Z',
      '2026-12-10T12:00:00.500Z',
    ]);
  });
});
