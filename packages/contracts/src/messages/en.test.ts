import { describe, expect, it } from 'vitest';
import { ERROR_CATALOG, ERROR_CODES } from '../errors.js';
import { MESSAGES_EN, isMessageKey } from './en.js';

describe('MESSAGES_EN', () => {
  it('has a default text for every catalog message key', () => {
    for (const code of ERROR_CODES) {
      expect(isMessageKey(ERROR_CATALOG[code].messageKey)).toBe(true);
    }
  });

  it('uses static, complete sentences', () => {
    for (const [key, text] of Object.entries(MESSAGES_EN)) {
      expect(key).toMatch(/^pos\.[a-z]+\.[a-z][a-zA-Z]*$/);
      expect(text).toMatch(/^[A-Z].*\.$/);
      expect(text).not.toMatch(/[{}<>]/);
    }
  });

  it('does not treat unknown or inherited keys as message keys', () => {
    expect(isMessageKey('pos.error.nope')).toBe(false);
    expect(isMessageKey('toString')).toBe(false);
  });
});
