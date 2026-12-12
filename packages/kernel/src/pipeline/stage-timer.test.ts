import { describe, expect, it } from 'vitest';
import { StageTimer } from './stage-timer.js';

describe('StageTimer', () => {
  it('times each stage until the next starts, accumulating re-entered stages', () => {
    let now = 0;
    const timer = new StageTimer('S3', () => now);
    now = 2;
    timer.stage = 'S7';
    now = 5;
    timer.stage = 'S8';
    now = 6;
    // A transaction retry re-enters S7.
    timer.stage = 'S7';
    now = 10;
    timer.stage = 'S12';
    now = 13;
    expect(timer.stage).toBe('S12');
    expect(timer.finish()).toEqual({ S3: 2, S7: 7, S8: 1, S12: 3 });
  });

  it('keeps the resolved resource for failure attribution', () => {
    const timer = new StageTimer('S8', () => 0);
    expect(timer.resource).toBeUndefined();
  });
});
