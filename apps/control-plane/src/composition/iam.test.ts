import { CommandRegistry, QueryRegistry, defineCommand, defineQuery } from '@procedureos/kernel';
import { FixedClock, trustedContext } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { getSystemStatusQuery } from '../kernel/queries/get-system-status.js';
import { getMyCapabilitiesQuery, previewRoleMappingQuery } from '../modules/iam/index.js';
import { sourceQueries } from '../modules/source/index.js';
import {
  authzTelemetry,
  capabilitiesTelemetry,
  checkRegistrationConformance,
  composeAuthorization,
  groupTelemetry,
  policyListenerTelemetry,
  roleMappingTelemetry,
} from './iam.js';
import { CompositionError } from './ports.js';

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

describe('groupTelemetry (S03 design §8, T03-015)', () => {
  it('counts refreshes by outcome and records the cache age by freshness class', async () => {
    const metrics = new Registry();
    const record = groupTelemetry(metrics);
    record({ freshnessClass: 'controlled', cacheAgeSeconds: 30, outcome: 'cached' });
    record({ freshnessClass: 'controlled', cacheAgeSeconds: 61, outcome: 'ok' });
    record({ freshnessClass: 'other', cacheAgeSeconds: 1_000, outcome: 'stale_used' });
    record({ freshnessClass: 'other', cacheAgeSeconds: null, outcome: 'failed' });
    expect(await linesOf(metrics, 'pos_authz_group_refresh_total{')).toEqual([
      'pos_authz_group_refresh_total{outcome="ok"} 1',
      'pos_authz_group_refresh_total{outcome="stale_used"} 1',
      'pos_authz_group_refresh_total{outcome="failed"} 1',
    ]);
    expect(await linesOf(metrics, 'pos_authz_group_cache_age_seconds_count')).toEqual([
      'pos_authz_group_cache_age_seconds_count{class="controlled"} 2',
      'pos_authz_group_cache_age_seconds_count{class="other"} 1',
    ]);
  });
});

describe('roleMappingTelemetry (S03 design §8, T03-017)', () => {
  it('counts resolutions by status and expansion', async () => {
    const metrics = new Registry();
    const record = roleMappingTelemetry(metrics);
    record({ status: 'RESOLVED', expanded: false });
    record({ status: 'PARTIAL', expanded: true });
    record({ status: 'PARTIAL', expanded: true });
    expect(await linesOf(metrics, 'pos_role_mapping_resolutions_total{')).toEqual([
      'pos_role_mapping_resolutions_total{status="RESOLVED",expanded="false"} 1',
      'pos_role_mapping_resolutions_total{status="PARTIAL",expanded="true"} 2',
    ]);
  });
});

describe('policyListenerTelemetry (T03-023)', () => {
  it('reports whether the policy cache hears pos_policy_changed, and logs each change', async () => {
    const metrics = new Registry();
    const logged: string[] = [];
    const logger = {
      info: (_fields: object, event: string) => logged.push(event),
      warn: (_fields: object, event: string) => logged.push(event),
    };
    const record = policyListenerTelemetry(metrics, logger);
    const up = () => linesOf(metrics, 'pos_policy_cache_listener_up ');
    expect(await up()).toEqual(['pos_policy_cache_listener_up 0']);
    record({ type: 'listening', reconnected: false });
    expect(await up()).toEqual(['pos_policy_cache_listener_up 1']);
    record({ type: 'lost', errorName: 'Error' });
    expect(await up()).toEqual(['pos_policy_cache_listener_up 0']);
    record({ type: 'connect_failed', attempt: 1, retryInMs: 150, errorName: 'KernelError' });
    record({ type: 'listening', reconnected: true });
    expect(await up()).toEqual(['pos_policy_cache_listener_up 1']);
    record({ type: 'closed' });
    expect(await up()).toEqual(['pos_policy_cache_listener_up 0']);
    expect(logged).toEqual([
      'iam.policy_listener.listening',
      'iam.policy_listener.lost',
      'iam.policy_listener.connect_failed',
      'iam.policy_listener.listening',
    ]);
  });
});

describe('composeAuthorization', () => {
  const noDatabase = {
    withReadTx: () => Promise.reject(new Error('no database in this test')),
    withTenantTx: () => Promise.reject(new Error('no database in this test')),
    listen: () => Promise.reject(new Error('no database in this test')),
  };
  const clock = new FixedClock('2026-12-11T09:00:00.000Z');

  it('listens for policy changes once started, until closed', async () => {
    const channels: string[][] = [];
    let closed = 0;
    const events: string[] = [];
    const { policyChanges } = composeAuthorization({
      db: {
        ...noDatabase,
        listen: (_pool, listened) => {
          channels.push([...listened]);
          return Promise.resolve({
            close: () => {
              closed += 1;
              return Promise.resolve();
            },
          });
        },
      },
      clock,
      onPolicyListener: (event) => events.push(event.type),
    });
    expect(channels).toEqual([]);
    await policyChanges.start();
    await policyChanges.close();
    expect([channels, closed, events]).toEqual([
      [['pos_policy_changed']],
      1,
      ['listening', 'closed'],
    ]);
  });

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

  it('refuses a role-mapping key case variant before any read', async () => {
    const statuses: string[] = [];
    const { roleMappings } = composeAuthorization({
      db: noDatabase,
      clock,
      onRoleMappingResolution: (event) => statuses.push(event.status),
    });
    await expect(
      roleMappings.resolveRoleMapping(trustedContext(), 'Finance-Approvers', clock.now()),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      roleMappings.resolveRoleMapping(trustedContext(), 'finance-approvers', clock.now()),
    ).rejects.toThrow('no database in this test');
    expect(statuses).toEqual([]);
  });
});

describe('checkRegistrationConformance (S03-DR-051, S03-AC-029)', () => {
  const capabilities = {
    getMyCapabilities: () => Promise.reject(new Error('no capabilities in this test')),
  };
  const apiQueries = () =>
    new QueryRegistry()
      .registerKernel(
        getSystemStatusQuery({ version: '0', buildSha: 'sha', environment: 'development' }),
      )
      .registerKernel(getMyCapabilitiesQuery(capabilities))
      .register(
        previewRoleMappingQuery({
          previewRoleMapping: () => Promise.reject(new Error('no role mappings in this test')),
        }),
      );
  const handler = () => Promise.reject(new Error('not run'));

  it('passes the registrations the api serves today', () => {
    expect(() => {
      checkRegistrationConformance({
        commands: new CommandRegistry().seal(),
        queries: apiQueries().seal(),
      });
    }).not.toThrow();
  });

  it('passes the source reads, which name the catalog as their resource', () => {
    const registry = apiQueries();
    const source = sourceQueries({
      viewer: { canRead: () => Promise.reject(new Error('no viewer in this test')) },
      blobs: () => {
        throw new Error('no blobs in this test');
      },
    });
    for (const query of source) registry.register(query);
    expect(() => {
      checkRegistrationConformance({
        commands: new CommandRegistry().seal(),
        queries: registry.seal(),
      });
    }).not.toThrow();
  });

  it('refuses to start with every violation listed', () => {
    const publish = defineCommand({
      name: 'publishVersion',
      payload: z.object({}).strict(),
      result: z.object({}),
      permission: 'procedure.publish',
      resource: () => Promise.resolve(null),
      handler,
    });
    // `defineCommand` refuses this itself; a definition frozen by hand reaches the registry.
    const forged = Object.freeze({ ...publish, allowedPrincipals: ['USER', 'APP'] as const });
    const preview = defineQuery({
      name: 'previewApproval',
      params: z.object({}).strict(),
      kind: 'GET',
      result: z.object({}),
      permission: 'approval.decide',
      handler,
    });
    const error: unknown = (() => {
      try {
        checkRegistrationConformance({
          commands: new CommandRegistry().register(forged).seal(),
          queries: apiQueries().register(preview).seal(),
        });
        return undefined;
      } catch (thrown) {
        return thrown;
      }
    })();
    expect(error).toBeInstanceOf(CompositionError);
    expect((error as Error).message).toBe(
      '3 registration(s) break the principal policy (S03-DR-051): ' +
        'command publishVersion allows APP, which CONTROLLED_COMMAND makes DENIED; ' +
        'query previewApproval allows AGENT_ON_BEHALF_OF_USER, which CONTROLLED_COMMAND makes DENIED; ' +
        'query previewApproval needs a resource resolver: approval.decide never applies to the tenant',
    );
  });
});
