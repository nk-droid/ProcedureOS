import { describe, expect, it } from 'vitest';
import { KernelInvariantError } from '../errors/invariant.js';
import { principalKey } from './principal-key.js';

describe('principalKey (S02-DR-040)', () => {
  it.each([
    [{ type: 'USER', accountId: 'acc-1' }, 'USER:acc-1'],
    [
      { type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'acc-1', agent: 'ROVO', toolKey: 'tool' },
      'AGENT:ROVO:acc-1',
    ],
    [{ type: 'APP', reason: 'LIFECYCLE' }, 'APP:LIFECYCLE'],
    [{ type: 'SYSTEM_JOB', jobKey: 'job:evt:1' }, 'SYSTEM_JOB:job:evt:1'],
  ] as const)('keys %o as %s', (principal, key) => {
    expect(principalKey(principal)).toBe(key);
  });

  it('refuses keys longer than the column allows', () => {
    expect(() => principalKey({ type: 'SYSTEM_JOB', jobKey: 'j'.repeat(190) })).toThrow(
      KernelInvariantError,
    );
    expect(principalKey({ type: 'SYSTEM_JOB', jobKey: 'j'.repeat(189) })).toHaveLength(200);
  });
});
