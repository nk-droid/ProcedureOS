import { describe, expect, it } from 'vitest';
import { shortSha } from './system-status.js';

describe('shortSha', () => {
  it('shortens SHAs', () => {
    expect(shortSha('abc1234def'.padEnd(40, '0'))).toBe('abc1234');
  });
});
