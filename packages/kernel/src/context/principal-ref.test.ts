import { describe, expect, it } from 'vitest';
import { principalRef } from './principal-ref.js';

describe('principalRef', () => {
  it('formats each principal type', () => {
    expect(principalRef({ type: 'USER', accountId: 'acc-1' })).toBe('acc-1');
    expect(
      principalRef({
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: 'acc-2',
        agent: 'ROVO',
        toolKey: 'pos.listRuns',
      }),
    ).toBe('acc-2');
    expect(principalRef({ type: 'APP', reason: 'LIFECYCLE' })).toBe('APP:LIFECYCLE');
    expect(principalRef({ type: 'SYSTEM_JOB', jobKey: 'outbox.publish' })).toBe(
      'SYSTEM_JOB:outbox.publish',
    );
  });
});
