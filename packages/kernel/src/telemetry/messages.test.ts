import { describe, expect, it } from 'vitest';
import { INVALID_LOG_MESSAGE, KERNEL_LOG_MESSAGES, isLogMessage } from './messages.js';

describe('the log message catalog', () => {
  it('holds unique event names only', () => {
    expect(new Set(KERNEL_LOG_MESSAGES).size).toBe(KERNEL_LOG_MESSAGES.length);
    expect(KERNEL_LOG_MESSAGES.filter((message) => !isLogMessage(message))).toEqual([]);
    expect(KERNEL_LOG_MESSAGES).toContain(INVALID_LOG_MESSAGE);
  });

  it.each([
    ['free text', 'user 5b10ac8d logged in'],
    ['one segment', 'started'],
    ['upper case', 'Fit.Verified'],
    ['an interpolated value', 'job.failed:42'],
    ['an email', 'mail.sent.to@example.com'],
    ['a trailing dot', 'job.'],
    ['more than 64 characters', `job.${'a'.repeat(61)}`],
    ['a non-string', 42],
  ])('refuses %s', (_name, value) => {
    expect(isLogMessage(value)).toBe(false);
  });
});
