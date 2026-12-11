import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { authzTelemetry, capabilitiesTelemetry, composeAuthorization } from './iam.js';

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

describe('capabilitiesTelemetry (S03 design §8)', () => {
  it('times calls by the size class of the request', async () => {
    const metrics = new Registry();
    const record = capabilitiesTelemetry(metrics);
    for (const resourceCount of [0, 1, 7, 50, 51, 100, 101]) {
      record({ resourceCount, durationMs: 20 });
    }
    expect(await linesOf(metrics, 'pos_capabilities_duration_seconds_count')).toEqual([
      'pos_capabilities_duration_seconds_count{resource_count_bucket="le_1"} 2',
      'pos_capabilities_duration_seconds_count{resource_count_bucket="le_10"} 1',
      'pos_capabilities_duration_seconds_count{resource_count_bucket="le_50"} 1',
      'pos_capabilities_duration_seconds_count{resource_count_bucket="le_100"} 2',
      'pos_capabilities_duration_seconds_count{resource_count_bucket="over_100"} 1',
    ]);
  });
});

describe('composeAuthorization', () => {
  const noDatabase = { withReadTx: () => Promise.reject(new Error('no database in this test')) };
  const clock = new FixedClock('2026-12-11T09:00:00.000Z');

  it('fails closed when a controlled check arrives outside a command transaction', async () => {
    const events: string[] = [];
    const { authz } = composeAuthorization({
      db: noDatabase,
      clock,
      onDecision: (event) => events.push(event.decision),
    });
    await expect(
      authz.authorize(trustedContext(), 'approval.decide', { kind: 'APPROVAL', id: 'apr_1' }),
    ).rejects.toMatchObject({ invariant: 'iam.controlled_without_tx' });
    expect(events).toEqual(['ERROR']);
  });

  it('registers the facts loaders and reports the kinds without one', () => {
    const { factsLoaders } = composeAuthorization({
      db: noDatabase,
      clock,
      factsLoaders: [
        {
          module: 'execution',
          kinds: ['EXECUTION', 'APPROVAL'],
          load: () => Promise.resolve(new Map()),
        },
      ],
    });
    expect(factsLoaders.loaded).toEqual(['TENANT', 'EXECUTION', 'APPROVAL']);
    expect(factsLoaders.missing).toContain('PROCEDURE');
  });

  it('times every capabilities call, failed ones too', async () => {
    const counts: number[] = [];
    const { capabilities } = composeAuthorization({
      db: noDatabase,
      clock,
      onCapabilities: (event) => counts.push(event.resourceCount),
    });
    await expect(
      capabilities.getMyCapabilities(trustedContext(), [{ kind: 'APPROVAL', id: 'apr_1' }]),
    ).rejects.toThrow('no database in this test');
    expect(counts).toEqual([1]);
  });
});
