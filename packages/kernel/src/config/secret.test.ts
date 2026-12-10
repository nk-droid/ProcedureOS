import { format, inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { REDACTED, Secret, isSecret } from './secret.js';

const CANARY = 'canary-7f3a9c1e-secret-value';

describe('Secret', () => {
  const secret = new Secret(CANARY);

  it('reveals the wrapped value on request', () => {
    expect(secret.reveal()).toBe(CANARY);
    expect(new Secret(new Uint8Array([1, 2])).reveal()).toEqual(new Uint8Array([1, 2]));
  });

  it('redacts string conversion', () => {
    expect(String(secret)).toBe(REDACTED);
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions -- the accident under test
    expect(`${secret}`).toBe(REDACTED);
    expect(secret.toString()).toBe(REDACTED);
  });

  it('redacts JSON serialisation', () => {
    expect(JSON.stringify({ nested: { secret } })).toBe(`{"nested":{"secret":"${REDACTED}"}}`);
  });

  it('redacts node inspection and formatting', () => {
    const outputs = [
      inspect(secret),
      inspect({ secret }, { depth: 10, showHidden: true }),
      format('%s %o %O %j', secret, secret, { secret }, { secret }),
    ];
    for (const out of outputs) expect(out).not.toContain(CANARY);
    expect(inspect(secret)).toBe(`Secret(${REDACTED})`);
  });

  it('exposes no enumerable state', () => {
    expect(Object.keys(secret)).toEqual([]);
    expect(Object.getOwnPropertyNames(secret)).toEqual([]);
    expect(Object.isFrozen(secret)).toBe(true);
  });

  it('identifies secrets', () => {
    expect(isSecret(secret)).toBe(true);
    expect(isSecret(CANARY)).toBe(false);
  });
});
