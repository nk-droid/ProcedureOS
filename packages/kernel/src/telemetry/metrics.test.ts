import { describe, expect, it } from 'vitest';
import { KernelInvariantError } from '../errors/invariant.js';
import {
  DENIED_METRIC_LABELS,
  KERNEL_METRICS,
  LABEL_REGISTRIES,
  MemoryMetricBackend,
  MetricRegistry,
  OTHER_LABEL_VALUE,
  SEEDED_RESULTS,
  cappedLabel,
  counterMetric,
  enumLabel,
  gaugeMetric,
  histogramMetric,
  labelNameProblem,
  metricCatalogProblems,
  registryLabel,
  seedOperationSeries,
} from './metrics.js';
import type { LabelRegistry, MetricCatalog } from './metrics.js';

const ALL_REGISTRIES: Partial<Record<LabelRegistry, readonly string[]>> = Object.fromEntries(
  LABEL_REGISTRIES.map((r) => [r, []]),
);

const registry = (labelValues: Partial<Record<LabelRegistry, readonly string[]>> = {}) => {
  const backend = new MemoryMetricBackend();
  return {
    backend,
    metrics: new MetricRegistry({ backend, labelValues: { ...ALL_REGISTRIES, ...labelValues } }),
  };
};

describe('metric catalog guard (S02-DR-124, S02-AC-040)', () => {
  it('accepts the kernel catalog', () => {
    expect(metricCatalogProblems(KERNEL_METRICS)).toEqual([]);
  });

  it('names no tenant, account or identifier label in the kernel catalog', () => {
    for (const spec of Object.values(KERNEL_METRICS as MetricCatalog)) {
      for (const label of Object.keys(spec.labels)) {
        expect(labelNameProblem(label)).toBeNull();
        expect(DENIED_METRIC_LABELS).not.toContain(label);
      }
    }
  });

  it.each(['tenant', 'tenant_id', 'account', 'account_id', 'aggregate_id', 'user', 'job_id', 'id'])(
    'refuses the label %s',
    (label) => {
      const catalog = {
        pos_test_things_total: counterMetric({
          help: 'Things.',
          labels: { [label]: enumLabel('a') },
          source: 'test',
        }),
      };
      expect(metricCatalogProblems(catalog)).toEqual([
        `pos_test_things_total: label ${label} names an identity; tenants, accounts and IDs are never labels`,
      ]);
    },
  );

  it('enforces pos_<area>_<name>_<unit> per type', () => {
    const catalog = {
      pos_things: counterMetric({ help: 'Things.', labels: {}, source: 'test' }),
      pos_test_duration_ms: histogramMetric({
        help: 'Duration.',
        labels: {},
        buckets: [1],
        source: 'test',
      }),
      pos_test_open_total: gaugeMetric({ help: 'Open.', labels: {}, source: 'test' }),
      things_total: counterMetric({ help: 'Things.', labels: {}, source: 'test' }),
    };
    expect(metricCatalogProblems(catalog)).toEqual([
      'pos_things: does not follow pos_<area>_<name>_<unit>',
      'pos_test_duration_ms: is a histogram not in _seconds or _bytes',
      'pos_test_open_total: is a gauge ending in _total',
      'things_total: does not follow pos_<area>_<name>_<unit>',
    ]);
  });

  it('requires every label set to be finite', () => {
    const catalog = {
      pos_test_empty_total: counterMetric({
        help: 'E.',
        labels: { kind: enumLabel() },
        source: 't',
      }),
      pos_test_capped_total: counterMetric({
        help: 'C.',
        labels: { kind: cappedLabel(/^[a-z]+$/, 0) },
        source: 't',
      }),
      pos_test_command_total: counterMetric({
        help: 'C.',
        labels: { command: registryLabel('command') },
        source: 't',
      }),
    };
    expect(metricCatalogProblems(catalog, new Set())).toEqual([
      'pos_test_empty_total: label kind has no values',
      'pos_test_capped_total: label kind has no cap',
      'pos_test_command_total: label command takes its values from the command registry, which was not supplied',
    ]);
  });

  it('refuses unordered buckets and duplicate definitions', () => {
    const { metrics } = registry();
    const catalog = {
      pos_test_wait_seconds: histogramMetric({
        help: 'Wait.',
        labels: {},
        buckets: [1, 0.5],
        source: 't',
      }),
    };
    expect(() => metrics.define(catalog)).toThrow(KernelInvariantError);
    metrics.define(KERNEL_METRICS);
    expect(() => metrics.define({ pos_jwks_keys: KERNEL_METRICS.pos_jwks_keys })).toThrow(
      /pos_jwks_keys: is already defined/,
    );
  });

  it('fails startup when a registry a label draws from is missing', () => {
    const backend = new MemoryMetricBackend();
    const metrics = new MetricRegistry({ backend, labelValues: { command: ['a'] } });
    expect(() => metrics.define(KERNEL_METRICS)).toThrow(/which was not supplied/);
    expect(backend.names).toEqual([]);
  });
});

describe('metric registry', () => {
  it('records registered values and folds everything else into other', () => {
    const { backend, metrics } = registry({ command: ['approveStep'] });
    const m = metrics.define(KERNEL_METRICS);
    m.pos_command_total.inc({ command: 'approveStep', result: 'SUCCEEDED', code: '', stage: '' });
    m.pos_command_total.inc({
      command: 'tnt_01ABC',
      result: 'WHATEVER',
      code: 'NOPE',
      stage: 'S99',
    });
    m.pos_command_total.inc({
      command: 'unknown',
      result: 'REJECTED',
      code: 'NOT_FOUND',
      stage: 'S3',
    });
    expect(backend.series('pos_command_total').map((s) => s.labels)).toEqual([
      { command: 'approveStep', result: 'SUCCEEDED', code: '', stage: '' },
      {
        command: OTHER_LABEL_VALUE,
        result: OTHER_LABEL_VALUE,
        code: OTHER_LABEL_VALUE,
        stage: OTHER_LABEL_VALUE,
      },
      { command: 'unknown', result: 'REJECTED', code: 'NOT_FOUND', stage: 'S3' },
    ]);
  });

  it('caps the distinct values of a capped label', () => {
    const { backend, metrics } = registry();
    const m = metrics.define({
      pos_test_invariants_total: counterMetric({
        help: 'I.',
        labels: { invariant: cappedLabel(/^[a-z.]+$/, 2) },
        source: 't',
      }),
    });
    for (const invariant of ['a.b', 'c.d', 'e.f', 'a.b', 'NOT VALID']) {
      m.pos_test_invariants_total.inc({ invariant });
    }
    expect(
      backend.series('pos_test_invariants_total').map((s) => [s.labels['invariant'], s.value]),
    ).toEqual([
      ['a.b', 2],
      ['c.d', 1],
      [OTHER_LABEL_VALUE, 2],
    ]);
  });

  it('never throws from recording, whatever the backend does', () => {
    const metrics = new MetricRegistry({
      backend: {
        counter: () => ({
          inc: () => {
            throw new Error('backend down');
          },
        }),
        histogram: () => ({ observe: () => undefined, zero: () => undefined }),
        gauge: () => ({ set: () => undefined, onCollect: () => undefined }),
      },
      labelValues: ALL_REGISTRIES,
    });
    const m = metrics.define(KERNEL_METRICS);
    expect(() => {
      m.pos_clock_regressions_total.inc({});
    }).not.toThrow();
  });

  it('reads gauges at collection time', () => {
    const { backend, metrics } = registry();
    const m = metrics.define(KERNEL_METRICS);
    let lag = 0.25;
    m.pos_event_loop_lag_seconds.onCollect(() => {
      m.pos_event_loop_lag_seconds.set({}, lag);
    });
    expect(backend.series('pos_event_loop_lag_seconds')[0]?.value).toBe(0.25);
    lag = 1.5;
    expect(backend.series('pos_event_loop_lag_seconds')[0]?.value).toBe(1.5);
  });
});

describe('registry-driven series (NFR-MAINT-003)', () => {
  it('creates success, failure and latency series for every registered operation', () => {
    const operations = {
      commands: ['approveStep', 'setFeatureFlag'],
      queries: ['listRoles'],
      tasks: ['pos.event.deliver', 'kernel.workers.sweep'],
      consumers: ['analytics.onStepApproved'],
    };
    const { backend, metrics } = registry({
      command: operations.commands,
      query: operations.queries,
      task: operations.tasks,
      consumer: operations.consumers,
    });
    const m = metrics.define(KERNEL_METRICS);
    seedOperationSeries(m, operations);

    const labelsOf = (name: string) => backend.series(name).map((s) => s.labels);
    for (const command of operations.commands) {
      for (const result of SEEDED_RESULTS.command) {
        expect(labelsOf('pos_command_total')).toContainEqual({
          command,
          result,
          code: '',
          stage: '',
        });
        expect(labelsOf('pos_command_duration_seconds')).toContainEqual({ command, result });
      }
    }
    for (const query of operations.queries) {
      expect(labelsOf('pos_query_total')).toContainEqual({ query, result: 'REJECTED', code: '' });
      expect(labelsOf('pos_query_duration_seconds')).toContainEqual({ query });
    }
    for (const task of operations.tasks) {
      for (const result of SEEDED_RESULTS.task) {
        expect(labelsOf('pos_jobs_total')).toContainEqual({ task, result });
      }
      expect(labelsOf('pos_job_duration_seconds')).toContainEqual({ task });
    }
    for (const consumer of operations.consumers) {
      for (const result of SEEDED_RESULTS.consumer) {
        expect(labelsOf('pos_event_deliveries_total')).toContainEqual({ consumer, result });
        expect(labelsOf('pos_event_delivery_duration_seconds')).toContainEqual({
          consumer,
          result,
        });
      }
    }
    expect(backend.series('pos_command_total').every((s) => s.value === 0)).toBe(true);
  });
});
