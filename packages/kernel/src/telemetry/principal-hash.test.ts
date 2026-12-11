import { createHmac } from 'node:crypto';
import type { Principal } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { Secret } from '../config/secret.js';
import { MAX_PRINCIPAL_KEY_LENGTH } from '../idempotency/principal-key.js';
import { principalPseudonym } from '../pipeline/rejection-recorder.js';
import {
  PSEUDONYM_HEX_LENGTH,
  cloudHash,
  installationHash,
  principalHash,
  telemetryPseudonyms,
} from './principal-hash.js';

const SALT = new Secret(new Uint8Array(32).fill(7));
const OTHER_SALT = new Secret(new Uint8Array(32).fill(8));
const USER: Principal = { type: 'USER', accountId: '5b10ac8d82e05b22cc7d4ef5' };
const AGENT: Principal = {
  type: 'AGENT_ON_BEHALF_OF_USER',
  accountId: '5b10ac8d82e05b22cc7d4ef5',
  agent: 'ROVO',
  toolKey: 'pos-draft',
};
const HEX = new RegExp(`^[0-9a-f]{${String(PSEUDONYM_HEX_LENGTH)}}$`);

const hmac = (key: string): string =>
  createHmac('sha256', SALT.reveal()).update(key).digest('hex').slice(0, PSEUDONYM_HEX_LENGTH);

describe('principalHash', () => {
  it('is the keyed hash of the principal key, 16 hex characters', () => {
    expect(principalHash(SALT, USER)).toBe(hmac('USER:5b10ac8d82e05b22cc7d4ef5'));
    expect(principalHash(SALT, AGENT)).toBe(hmac('AGENT:ROVO:5b10ac8d82e05b22cc7d4ef5'));
    expect(principalHash(SALT, USER)).toMatch(HEX);
  });

  it('is stable per salt and tells principals and salts apart', () => {
    expect(principalHash(SALT, USER)).toBe(principalHash(SALT, { ...USER }));
    expect(principalHash(SALT, AGENT)).not.toBe(principalHash(SALT, USER));
    expect(principalHash(SALT, { type: 'USER', accountId: 'other' })).not.toBe(
      principalHash(SALT, USER),
    );
    expect(principalHash(OTHER_SALT, USER)).not.toBe(principalHash(SALT, USER));
  });

  it('never contains the accountId', () => {
    expect(principalHash(SALT, USER)).not.toContain(USER.accountId.slice(0, 8));
  });

  it('hashes a principal whose idempotency key would be too long instead of throwing', () => {
    const accountId = 'a'.repeat(MAX_PRINCIPAL_KEY_LENGTH);
    expect(principalHash(SALT, { type: 'USER', accountId })).toBe(hmac(`USER:${accountId}`));
  });

  it('is the pseudonym of CommandRejected: one implementation for logs and events', () => {
    expect(principalPseudonym).toBe(principalHash);
    expect(principalPseudonym(SALT, AGENT)).toBe(principalHash(SALT, AGENT));
  });
});

describe('installationHash and cloudHash', () => {
  it('hash installation and cloud IDs in their own domains', () => {
    const id = 'ari:cloud:ecosystem::installation/0f2c';
    expect(installationHash(SALT, id)).toBe(hmac(`INSTALLATION:${id}`));
    expect(cloudHash(SALT, id)).toBe(hmac(`CLOUD:${id}`));
    expect(installationHash(SALT, id)).not.toBe(cloudHash(SALT, id));
    expect(installationHash(SALT, id)).toMatch(HEX);
    expect(installationHash(OTHER_SALT, id)).not.toBe(installationHash(SALT, id));
  });
});

describe('telemetryPseudonyms', () => {
  it('binds the three pseudonyms to one salt', () => {
    const pseudonyms = telemetryPseudonyms(SALT);
    expect(Object.isFrozen(pseudonyms)).toBe(true);
    expect(pseudonyms.principalHash(USER)).toBe(principalHash(SALT, USER));
    expect(pseudonyms.installationHash('i-1')).toBe(installationHash(SALT, 'i-1'));
    expect(pseudonyms.cloudHash('c-1')).toBe(cloudHash(SALT, 'c-1'));
  });
});
