import { describe, expect, it } from 'vitest';
import { ManualTime } from '../../test/support/manual-time.js';
import { CircuitBreaker, DEFAULT_BREAKER } from './circuit-breaker.js';
import type { BreakerOutcome, BreakerTransition } from './circuit-breaker.js';

const KEY = 'tnt_a:JIRA';

function setup() {
  const time = new ManualTime();
  const transitions: string[] = [];
  const breaker = new CircuitBreaker(time, DEFAULT_BREAKER, (t: BreakerTransition) =>
    transitions.push(`${t.key} ${t.from}->${t.to}`),
  );
  const attempt = (outcome: BreakerOutcome, key = KEY): boolean => {
    const permit = breaker.tryAcquire(key);
    permit?.record(outcome);
    return permit !== null;
  };
  return { time, breaker, transitions, attempt };
}

describe('CircuitBreaker (S15-DR-024, fake clock)', () => {
  it('uses 5 failures in 60 s and a 30 s open period by default', () => {
    expect(DEFAULT_BREAKER).toEqual({ failureThreshold: 5, windowMs: 60_000, openMs: 30_000 });
  });

  it('opens after 5 consecutive failures within 60 s', async () => {
    const { time, breaker, transitions, attempt } = setup();
    for (let i = 0; i < 4; i += 1) {
      expect(attempt('FAILURE')).toBe(true);
      await time.advance(10_000);
    }
    expect(breaker.state(KEY)).toBe('CLOSED');
    expect(attempt('FAILURE')).toBe(true);
    expect(breaker.state(KEY)).toBe('OPEN');
    expect(breaker.tryAcquire(KEY)).toBeNull();
    expect(transitions).toEqual([`${KEY} CLOSED->OPEN`]);
  });

  it('does not open when the failures are spread over more than 60 s', async () => {
    const { time, breaker, attempt } = setup();
    for (let i = 0; i < 10; i += 1) {
      attempt('FAILURE');
      await time.advance(15_000);
    }
    expect(breaker.state(KEY)).toBe('CLOSED');
  });

  it('needs consecutive failures: an upstream answer resets the run', () => {
    const { breaker, attempt } = setup();
    for (let i = 0; i < 4; i += 1) attempt('FAILURE');
    attempt('SUCCESS');
    for (let i = 0; i < 4; i += 1) attempt('FAILURE');
    expect(breaker.state(KEY)).toBe('CLOSED');
    attempt('NEUTRAL');
    attempt('FAILURE');
    expect(breaker.state(KEY)).toBe('OPEN');
  });

  it('fails fast for 30 s, then admits exactly one half-open probe', async () => {
    const { time, breaker, attempt } = setup();
    for (let i = 0; i < 5; i += 1) attempt('FAILURE');
    await time.advance(29_999);
    expect(breaker.tryAcquire(KEY)).toBeNull();
    await time.advance(1);
    expect(breaker.state(KEY)).toBe('HALF_OPEN');
    const probe = breaker.tryAcquire(KEY);
    expect(probe?.probe).toBe(true);
    expect(breaker.tryAcquire(KEY)).toBeNull();
    probe?.record('SUCCESS');
    expect(breaker.state(KEY)).toBe('CLOSED');
    expect(attempt('SUCCESS')).toBe(true);
  });

  it('re-opens for another 30 s when the probe fails', async () => {
    const { time, breaker, transitions, attempt } = setup();
    for (let i = 0; i < 5; i += 1) attempt('FAILURE');
    await time.advance(30_000);
    expect(attempt('FAILURE')).toBe(true);
    expect(breaker.state(KEY)).toBe('OPEN');
    await time.advance(29_000);
    expect(breaker.tryAcquire(KEY)).toBeNull();
    await time.advance(1_000);
    expect(attempt('SUCCESS')).toBe(true);
    expect(transitions).toEqual([
      `${KEY} CLOSED->OPEN`,
      `${KEY} OPEN->HALF_OPEN`,
      `${KEY} HALF_OPEN->OPEN`,
      `${KEY} OPEN->HALF_OPEN`,
      `${KEY} HALF_OPEN->CLOSED`,
    ]);
  });

  it('frees the probe slot when the probe learns nothing', async () => {
    const { time, breaker, attempt } = setup();
    for (let i = 0; i < 5; i += 1) attempt('FAILURE');
    await time.advance(30_000);
    expect(attempt('NEUTRAL')).toBe(true);
    expect(breaker.state(KEY)).toBe('HALF_OPEN');
    expect(breaker.tryAcquire(KEY)?.probe).toBe(true);
  });

  it('ignores late results from attempts admitted before the circuit opened', () => {
    const { breaker, attempt } = setup();
    const early = breaker.tryAcquire(KEY);
    for (let i = 0; i < 5; i += 1) attempt('FAILURE');
    early?.record('SUCCESS');
    expect(breaker.state(KEY)).toBe('OPEN');
  });

  it('counts only the first record of a permit', () => {
    const { breaker } = setup();
    const permit = breaker.tryAcquire(KEY);
    for (let i = 0; i < 5; i += 1) permit?.record('FAILURE');
    expect(breaker.state(KEY)).toBe('CLOSED');
  });

  it('keeps tenants and products apart', () => {
    const { breaker, attempt } = setup();
    for (let i = 0; i < 5; i += 1) attempt('FAILURE', 'tnt_a:JIRA');
    expect(breaker.state('tnt_a:JIRA')).toBe('OPEN');
    expect(breaker.state('tnt_a:CONFLUENCE')).toBe('CLOSED');
    expect(breaker.state('tnt_b:JIRA')).toBe('CLOSED');
  });

  it('keeps working when the transition hook throws', () => {
    const breaker = new CircuitBreaker(new ManualTime(), DEFAULT_BREAKER, () => {
      throw new Error('metrics down');
    });
    for (let i = 0; i < 5; i += 1) breaker.tryAcquire(KEY)?.record('FAILURE');
    expect(breaker.state(KEY)).toBe('OPEN');
  });
});
