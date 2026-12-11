import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TokenVault, claimGatewayTokenReader } from './token-vault.js';

const readToken = claimGatewayTokenReader();
const USER = 'user-token-canary-AbC123';
const APP = 'app-token-canary-XyZ789';
const headers = { 'x-forge-oauth-user': `Bearer ${USER}`, 'x-forge-oauth-system': APP };

describe('TokenVault (S02-DR-009, token-vault)', () => {
  it('exposes availability and gives values only to the gateway reader', () => {
    const vault = TokenVault.capture(headers, { userTokenAllowed: true });
    expect(vault.available).toEqual({ user: true, app: true });
    expect(readToken(vault, 'user')).toBe(USER);
    expect(readToken(vault, 'app')).toBe(APP);
  });

  it('keeps no user token when the surface does not act for a user', () => {
    const vault = TokenVault.capture(headers, { userTokenAllowed: false });
    expect(vault.available).toEqual({ user: false, app: true });
    expect(readToken(vault, 'user')).toBeNull();
  });

  it('never reveals values through enumeration, serialization or inspection', () => {
    const vault = TokenVault.capture(headers, { userTokenAllowed: true });
    expect(Object.keys(vault)).toEqual([]);
    expect(() => JSON.stringify({ vault })).toThrow('cannot be serialized');
    expect(String(vault)).toBe('TokenVault [redacted]');
    expect(inspect(vault, { showHidden: true, depth: 5 })).toBe('TokenVault [redacted]');
    expect(inspect({ nested: vault })).not.toContain(APP);
  });

  it('drops values when cleared', () => {
    const vault = TokenVault.capture(headers, { userTokenAllowed: true });
    vault.clear();
    expect(vault.available).toEqual({ user: false, app: false });
    expect(readToken(vault, 'app')).toBeNull();
  });

  it('treats malformed, oversized and repeated headers as absent', () => {
    for (const value of ['', 'Bearer ', 'has space', 'x'.repeat(8_193), ['a', 'b']]) {
      const vault = TokenVault.capture(
        { 'x-forge-oauth-system': value },
        { userTokenAllowed: true },
      );
      expect(vault.available.app).toBe(false);
    }
    expect(TokenVault.empty().available).toEqual({ user: false, app: false });
  });

  it('grants the reader only once', () => {
    expect(() => claimGatewayTokenReader()).toThrow('already claimed');
  });
});
