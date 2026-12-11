import { describe, expect, it } from 'vitest';
import { evaluatedPrincipalOf } from './decision.js';

describe('evaluatedPrincipalOf (S03 design §4.1)', () => {
  it.each([
    [{ type: 'USER', accountId: 'a-1' }, 'user:a-1'],
    [
      { type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'a-1', agent: 'ROVO', toolKey: 'pos-draft' },
      'agent:ROVO:pos-draft:user:a-1',
    ],
    [{ type: 'APP', reason: 'LIFECYCLE' }, 'app:LIFECYCLE'],
    [{ type: 'SYSTEM_JOB', jobKey: 'outbox.publish' }, 'job:outbox.publish'],
    [
      { type: 'SYSTEM_JOB', jobKey: 'migration.apply', onBehalfOf: 'a-2' },
      'job:migration.apply:for:a-2',
    ],
  ] as const)('formats %j', (principal, expected) => {
    expect(evaluatedPrincipalOf(principal)).toBe(expected);
  });
});
