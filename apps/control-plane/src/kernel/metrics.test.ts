import type { AuthzDecision } from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  Database,
  FlagRegistry,
  KERNEL_METRICS,
  KernelAuditWriter,
  Secret,
  UlidGenerator,
  setFeatureFlagCommand,
} from '@procedureos/kernel';
import { FakeAuthorizationService, FakeFlagReader, FixedClock } from '@procedureos/kernel/testing';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { registerDeadLetterCommands } from '../composition/dead-letters.js';
import {
  authzTelemetry,
  capabilitiesTelemetry,
  groupTelemetry,
  policyListenerTelemetry,
  roleMappingTelemetry,
} from '../composition/iam.js';
import { CompositionError } from '../composition/ports.js';
import { composeQueries } from '../composition/queries.js';
import { composeTasks } from '../composition/tasks.js';
import { tenancyTelemetry } from '../composition/tenancy.js';
import { FIT_FAILURE_REASONS } from './fit/types.js';
import { HTTP_ROUTES } from './http/server.js';
import {
  LateMetrics,
  MAX_PENDING_METRIC_WRITES,
  checkMetricLabelNames,
  composeMetrics,
  emptyLabelValues,
  meteredAuthz,
  metricRecorder,
} from './metrics.js';

const clock = new FixedClock('2026-12-12T09:00:00.000Z');
const ids = new UlidGenerator();

// Pools connect lazily: composing the tasks never reaches this address.
const db = new Database({
  POS_ROLE: 'worker',
  POS_INSTANCE_ID: 'unit',
  DATABASE_URL_APP: new Secret('postgres://pos_app:x@127.0.0.1:9/none'),
  DATABASE_URL_KERNEL: new Secret('postgres://pos_kernel:x@127.0.0.1:9/none'),
  DB_POOL_APP_MAX: 1,
  DB_POOL_KERNEL_MAX: 1,
  DB_SSL_MODE: 'disable',
});

afterAll(async () => {
  await db.end();
});

const audit = new KernelAuditWriter({
  clock,
  ids,
  payloads: new AuditPayloadRegistry(),
  strictPayloads: true,
});

/** The registries the `api` and `worker` roles compose, as far as they need no database. */
function composedRegistries() {
  const { tasks, crons, subscriptions, scheduler } = composeTasks({ db, clock, ids, audit });
  const commands = registerDeadLetterCommands(
    new CommandRegistry().register(
      setFeatureFlagCommand({
        flags: new FlagRegistry().seal(),
        payloads: new AuditPayloadRegistry(),
      }),
    ),
    new AggregateLockRegistry(),
    { scheduler },
  ).seal();
  const refuse = () => Promise.reject(new Error('not composed in this test'));
  const queries = composeQueries({
    info: { version: '0.0.0', buildSha: '0'.repeat(40), environment: 'development' },
    db: { withReadTx: refuse, withTenantTx: refuse },
    flags: new FakeFlagReader(),
    flagDefinitions: new FlagRegistry().seal(),
    authz: new FakeAuthorizationService(),
    capabilities: { getMyCapabilities: refuse },
    roleMappings: { previewRoleMapping: refuse },
    audit: { append: refuse },
    cursorKeys: new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]),
    clock,
    onInvariant: () => undefined,
  }).registry;
  return { tasks, crons, subscriptions, commands, queries };
}

const linesOf = async (registry: Registry, prefix: string) =>
  (await registry.metrics()).split('\n').filter((line) => line.startsWith(prefix));

describe('composeMetrics (S02-AC-040)', () => {
  it('creates success, failure and latency series for every registered operation', async () => {
    const { tasks, crons, subscriptions, commands, queries } = composedRegistries();
    expect(commands.names().length).toBeGreaterThan(0);
    expect(queries.names().length).toBeGreaterThan(0);
    expect(tasks.keys().length).toBeGreaterThan(0);
    const registry = new Registry();
    composeMetrics(
      registry,
      {
        ...emptyLabelValues(),
        command: commands.names(),
        query: queries.names(),
        task: tasks.keys(),
        consumer: subscriptions.keys(),
        cron: crons.keys(),
        route: HTTP_ROUTES,
        fit_reason: FIT_FAILURE_REASONS,
      },
      {
        commands: commands.names(),
        queries: queries.names(),
        tasks: tasks.keys(),
        consumers: subscriptions.keys(),
      },
    );
    const text = await registry.metrics();
    for (const command of commands.names()) {
      for (const result of ['SUCCEEDED', 'REJECTED']) {
        expect(text).toContain(
          `pos_command_total{command="${command}",result="${result}",code="",stage=""} 0`,
        );
        expect(text).toContain(
          `pos_command_duration_seconds_count{command="${command}",result="${result}"} 0`,
        );
      }
    }
    for (const query of queries.names()) {
      for (const result of ['SUCCEEDED', 'REJECTED']) {
        expect(text).toContain(`pos_query_total{query="${query}",result="${result}",code=""} 0`);
      }
      expect(text).toContain(`pos_query_duration_seconds_count{query="${query}"} 0`);
    }
    for (const task of tasks.keys()) {
      for (const result of ['SUCCEEDED', 'RETRY_SCHEDULED', 'DEAD_LETTERED']) {
        expect(text).toContain(`pos_jobs_total{task="${task}",result="${result}"} 0`);
      }
      expect(text).toContain(`pos_job_duration_seconds_count{task="${task}"} 0`);
    }
    for (const consumer of subscriptions.keys()) {
      expect(text).toContain(
        `pos_event_deliveries_total{consumer="${consumer}",result="FAILED"} 0`,
      );
    }
  });

  it('declares every catalog series on the registry', async () => {
    const registry = new Registry();
    composeMetrics(registry, emptyLabelValues());
    const names = registry.getMetricsAsArray().map((metric) => metric.name);
    expect(names.sort()).toEqual(Object.keys(KERNEL_METRICS).sort());
    expect(await linesOf(registry, '# TYPE pos_command_total ')).toEqual([
      '# TYPE pos_command_total counter',
    ]);
  });

  it('records a label value outside its registry as other', async () => {
    const registry = new Registry();
    const metrics = composeMetrics(registry, { ...emptyLabelValues(), task: ['kernel.x'] });
    metrics.pos_jobs_total.inc({ task: 'tnt_01JF0000000000000000000000', result: 'SUCCEEDED' });
    expect(await linesOf(registry, 'pos_jobs_total{')).toEqual([
      'pos_jobs_total{task="other",result="SUCCEEDED"} 1',
    ]);
  });

  it('refuses to start without a registry a label draws from', () => {
    const missing: Partial<ReturnType<typeof emptyLabelValues>> = emptyLabelValues();
    delete missing.task;
    expect(() =>
      composeMetrics(new Registry(), missing as ReturnType<typeof emptyLabelValues>),
    ).toThrow(CompositionError);
  });
});

describe('checkMetricLabelNames (S02-AC-040)', () => {
  it('passes the default, S02 and S03 metrics of a process', () => {
    const registry = new Registry();
    collectDefaultMetrics({ register: registry });
    composeMetrics(registry, emptyLabelValues());
    tenancyTelemetry(registry, { info: () => undefined, warn: () => undefined }, 'development');
    authzTelemetry(registry);
    capabilitiesTelemetry(registry);
    groupTelemetry(registry);
    roleMappingTelemetry(registry);
    policyListenerTelemetry(registry, { info: () => undefined, warn: () => undefined });
    expect(() => {
      checkMetricLabelNames(registry);
    }).not.toThrow();
  });

  it('refuses any metric with a tenant, account or ID label', () => {
    const registry = new Registry();
    for (const [name, label] of [
      ['pos_probe_a_total', 'tenant_id'],
      ['pos_probe_b_total', 'account'],
      ['pos_probe_c_total', 'aggregate_id'],
    ] as const) {
      new Counter({ name, help: 'probe', labelNames: [label], registers: [registry] });
    }
    expect(() => {
      checkMetricLabelNames(registry);
    }).toThrow(/pos_probe_a_total label tenant_id.*pos_probe_b_total label account.*aggregate_id/);
  });
});

describe('LateMetrics', () => {
  it('replays what was recorded before the catalog bound, then records directly', async () => {
    const registry = new Registry();
    const late = new LateMetrics();
    late.record((m) => {
      m.pos_log_fields_dropped_total.inc({}, 2);
    });
    expect(await linesOf(registry, 'pos_log_fields_dropped_total ')).toEqual([]);
    late.bind(composeMetrics(registry, emptyLabelValues()));
    late.record((m) => {
      m.pos_log_fields_dropped_total.inc({});
    });
    expect(await linesOf(registry, 'pos_log_fields_dropped_total ')).toEqual([
      'pos_log_fields_dropped_total 3',
    ]);
  });

  it('keeps a bounded number of early writes', async () => {
    const registry = new Registry();
    const late = new LateMetrics();
    for (let i = 0; i < MAX_PENDING_METRIC_WRITES + 50; i += 1) {
      late.record((m) => {
        m.pos_clock_regressions_total.inc({});
      });
    }
    late.bind(composeMetrics(registry, emptyLabelValues()));
    expect(await linesOf(registry, 'pos_clock_regressions_total ')).toEqual([
      `pos_clock_regressions_total ${String(MAX_PENDING_METRIC_WRITES)}`,
    ]);
  });
});

describe('meteredAuthz', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const decision = (allowed: boolean) => ({ allowed }) as AuthzDecision;

  it('counts each call once by result, a slow answer as timeout', async () => {
    vi.useFakeTimers();
    const registry = new Registry();
    const metrics = metricRecorder(composeMetrics(registry, emptyLabelValues()));
    let slow: ((value: AuthzDecision) => void) | undefined;
    const answers = [
      () => Promise.resolve(decision(true)),
      () => Promise.resolve(decision(false)),
      () => Promise.reject(new Error('policy store down')),
      () =>
        new Promise<AuthzDecision>((resolve) => {
          slow = resolve;
        }),
      () => {
        throw new Error('synchronous failure');
      },
    ];
    const authz = meteredAuthz(
      { authorize: () => (answers.shift() ?? (() => Promise.resolve(decision(true))))() },
      metrics,
      2_000,
    );
    const call = () =>
      authz.authorize({} as never, 'procedure.author', { kind: 'TENANT' } as never);
    await call();
    await call();
    await expect(call()).rejects.toThrow('policy store down');
    const pending = call();
    expect(call).toThrow('synchronous failure');
    await vi.advanceTimersByTimeAsync(2_000);
    slow?.(decision(true));
    await pending;
    expect(await linesOf(registry, 'pos_authz_calls_total{')).toEqual([
      'pos_authz_calls_total{result="allow"} 1',
      'pos_authz_calls_total{result="deny"} 1',
      'pos_authz_calls_total{result="error"} 2',
      'pos_authz_calls_total{result="timeout"} 1',
    ]);
  });
});
