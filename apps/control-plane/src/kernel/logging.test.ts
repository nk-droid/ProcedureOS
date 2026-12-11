import { Secret } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { accountPseudonymizer } from './logging.js';

const ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';

describe('accountPseudonymizer (S02-DR-120)', () => {
  const pseudonymize = accountPseudonymizer(new Secret(new Uint8Array(32).fill(1)));

  it('is a stable 64-hex HMAC that does not contain the account ID', () => {
    const value = pseudonymize(ACCOUNT);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(value).toBe(pseudonymize(ACCOUNT));
    expect(value).not.toContain(ACCOUNT);
  });

  it('differs per account and per salt', () => {
    const other = accountPseudonymizer(new Secret(new Uint8Array(32).fill(2)));
    expect(pseudonymize(ACCOUNT)).not.toBe(pseudonymize(`${ACCOUNT}x`));
    expect(pseudonymize(ACCOUNT)).not.toBe(other(ACCOUNT));
  });
});
