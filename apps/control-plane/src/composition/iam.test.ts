import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { authzTelemetry, composeAuthorization } from './iam.js';

const linesOf = async (metrics: Registry, prefix: string) =>
  (await metrics.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('authzTelemetry (S03 design §8)', () => {
  it('counts decisions and times them', async () => {
    const metrics = new Registry();
    const record = authzTelemetry(metrics);
    record({
      permission: 'approval.decide',
      decision: 'DENY',
      code: 'SOD_VIOLATION',
      principalType: 'USER',
      controlled: true,
      groupRefresh: false,
      durationMs: 4,
    });
    record({
      permission: 'procedure.read',
      decision: 'ERROR',
      code: null,
      principalType: 'USER',
      controlled: false,
      groupRefresh: true,
      durationMs: 120,
    });
    expect(await linesOf(metrics, 'pos_authz_decisions_total{')).toEqual([
      'pos_authz_decisions_total{permission="approval.decide",decision="DENY",code="SOD_VIOLATION",principal_type="USER",controlled="true"} 1',
      'pos_authz_decisions_total{permission="procedure.read",decision="ERROR",code="NONE",principal_type="USER",controlled="false"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_authz_duration_seconds_count')).toEqual([
      'pos_authz_duration_seconds_count{controlled="true",group_refresh="false"} 1',
      'pos_authz_duration_seconds_count{controlled="false",group_refresh="true"} 1',
    ]);
  });
});

describe('composeAuthorization', () => {
  it('fails closed when a controlled check arrives outside a command transaction', async () => {
    const events: string[] = [];
    const authz = composeAuthorization({
      db: { withReadTx: () => Promise.reject(new Error('no database in this test')) },
      clock: new FixedClock('2026-12-11T09:00:00.000Z'),
      onDecision: (event) => events.push(event.decision),
    });
    await expect(
      authz.authorize(trustedContext(), 'approval.decide', { kind: 'APPROVAL', id: 'apr_1' }),
    ).rejects.toMatchObject({ invariant: 'iam.controlled_without_tx' });
    expect(events).toEqual(['ERROR']);
  });
});
