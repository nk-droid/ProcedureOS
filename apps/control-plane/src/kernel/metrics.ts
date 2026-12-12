import type { AuthorizationService } from '@procedureos/contracts';
import {
  KERNEL_METRICS,
  KernelInvariantError,
  LABEL_REGISTRIES,
  MetricRegistry,
  labelNameProblem,
  seedOperationSeries,
} from '@procedureos/kernel';
import type {
  KernelMetrics,
  LabelRegistry,
  MetricBackend,
  RegisteredOperations,
} from '@procedureos/kernel';
import { Counter, Gauge, Histogram } from 'prom-client';
import type { Registry } from 'prom-client';
import { CompositionError } from '../composition/ports.js';

/**
 * The S02 metrics catalog on prom-client (S02 design §8.2; T02-041). The kernel's `KERNEL_METRICS`
 * declares every series; the composition supplies the registries that bound its labels and gets
 * typed handles back. The startup guard refuses a catalog whose label sets are not finite or that
 * names a tenant or account label, and, over the whole process registry, any metric with such a
 * label (S02-AC-040).
 */

/** Every label registry's values: a registry left out would leave a label unbounded. */
export type MetricLabelValues = Readonly<Record<LabelRegistry, readonly string[]>>;

/** Every registry empty; compositions and tests override the ones they bound. */
export function emptyLabelValues(): Record<LabelRegistry, readonly string[]> {
  return Object.fromEntries(LABEL_REGISTRIES.map((name) => [name, []])) as unknown as Record<
    LabelRegistry,
    readonly string[]
  >;
}

/** prom-client series for the kernel's {@link MetricRegistry}. */
export function promMetricBackend(registry: Registry): MetricBackend {
  return {
    counter(name, spec) {
      const counter = new Counter({
        name,
        help: spec.help,
        labelNames: Object.keys(spec.labels),
        registers: [registry],
      });
      return {
        inc: (series, value) => {
          counter.inc(series, value);
        },
      };
    },
    histogram(name, spec) {
      const histogram = new Histogram({
        name,
        help: spec.help,
        labelNames: Object.keys(spec.labels),
        buckets: [...spec.buckets],
        registers: [registry],
      });
      return {
        observe: (series, value) => {
          histogram.observe(series, value);
        },
        zero: (series) => {
          histogram.zero(series);
        },
      };
    },
    gauge(name, spec) {
      const readers: (() => void)[] = [];
      const gauge = new Gauge({
        name,
        help: spec.help,
        labelNames: Object.keys(spec.labels),
        registers: [registry],
        collect() {
          for (const read of readers) read();
        },
      });
      return {
        set: (series, value) => {
          gauge.set(series, value);
        },
        onCollect: (read) => {
          readers.push(read);
        },
      };
    },
  };
}

/**
 * Defines the catalog on `registry` with `labelValues`, then creates the success, failure and
 * latency series of every registered command, query, task and consumer (S02-AC-040). Throws
 * {@link CompositionError} when the catalog fails the label guard.
 */
export function composeMetrics(
  registry: Registry,
  labelValues: MetricLabelValues,
  operations: RegisteredOperations = {},
): KernelMetrics {
  let metrics: KernelMetrics;
  try {
    metrics = new MetricRegistry({
      backend: promMetricBackend(registry),
      labelValues,
    }).define(KERNEL_METRICS);
  } catch (error) {
    if (error instanceof KernelInvariantError) throw new CompositionError(error.message);
    throw error;
  }
  seedOperationSeries(metrics, operations);
  return metrics;
}

/**
 * The process-wide label guard: every metric in `registry`, the catalog's and other slices'
 * (S03, S15) alike, has only allowed label names. Throws {@link CompositionError} listing each
 * offending metric.
 */
export function checkMetricLabelNames(registry: Registry): void {
  const problems: string[] = [];
  for (const metric of registry.getMetricsAsArray()) {
    const { labelNames = [] } = metric as { readonly labelNames?: readonly string[] };
    for (const label of labelNames) {
      const problem = labelNameProblem(label);
      if (problem !== null) problems.push(`${metric.name} label ${label} ${problem}`);
    }
  }
  if (problems.length > 0) {
    throw new CompositionError(`metric labels refused (S02-AC-040): ${problems.join('; ')}`);
  }
}

/** Where telemetry composed before the catalog records into it. */
export type MetricRecorder = {
  record(write: (metrics: KernelMetrics) => void): void;
};

/** Records straight into `metrics`. */
export function metricRecorder(metrics: KernelMetrics): MetricRecorder {
  return {
    record: (write) => {
      write(metrics);
    },
  };
}

const recorders = new WeakMap<Registry, MetricRecorder>();

/**
 * A recorder on the catalog defined once on `registry` with `labelValues` (other registries
 * empty), for tools and tests that compose a slice of a role; later calls for the same registry
 * share it.
 */
export function registryRecorder(
  registry: Registry,
  labelValues: Partial<MetricLabelValues> = {},
): MetricRecorder {
  let recorder = recorders.get(registry);
  if (recorder === undefined) {
    recorder = metricRecorder(composeMetrics(registry, { ...emptyLabelValues(), ...labelValues }));
    recorders.set(registry, recorder);
  }
  return recorder;
}

/** S9's budget for each `authorize` call (S02-DR-019): a later answer counts as `timeout`. */
export const AUTHORIZE_BUDGET_MS = 2_000;

type AuthzCallResult = 'allow' | 'deny' | 'error' | 'timeout';

/**
 * `authz` with every `authorize` call counted once in `pos_authz_calls_total{result}`; the
 * decision's latency is S03's `pos_authz_duration_seconds`.
 */
export function meteredAuthz(
  authz: Pick<AuthorizationService, 'authorize'>,
  metrics: MetricRecorder,
  budgetMs: number = AUTHORIZE_BUDGET_MS,
): Pick<AuthorizationService, 'authorize'> {
  return {
    authorize: (...args) => {
      let counted = false;
      const count = (result: AuthzCallResult) => {
        if (counted) return;
        counted = true;
        clearTimeout(timer);
        metrics.record((m) => {
          m.pos_authz_calls_total.inc({ result });
        });
      };
      const timer = setTimeout(() => {
        count('timeout');
      }, budgetMs);
      timer.unref();
      let call: ReturnType<AuthorizationService['authorize']>;
      try {
        call = authz.authorize(...args);
      } catch (error) {
        count('error');
        throw error;
      }
      call.then(
        (decision) => {
          count(decision.allowed ? 'allow' : 'deny');
        },
        () => {
          count('error');
        },
      );
      return call;
    },
  };
}

/** Writes kept for the catalog until it is bound, beyond which they are dropped. */
export const MAX_PENDING_METRIC_WRITES = 1_000;

/**
 * Catalog handles bound once the registries the labels draw from are sealed (late in start-up).
 * The logger, the clock and the caches compose earlier; what they record meanwhile is replayed at
 * {@link LateMetrics.bind}.
 */
export class LateMetrics implements MetricRecorder {
  #metrics: KernelMetrics | undefined;
  readonly #pending: ((metrics: KernelMetrics) => void)[] = [];

  record(write: (metrics: KernelMetrics) => void): void {
    if (this.#metrics !== undefined) {
      write(this.#metrics);
    } else if (this.#pending.length < MAX_PENDING_METRIC_WRITES) {
      this.#pending.push(write);
    }
  }

  bind(metrics: KernelMetrics): KernelMetrics {
    this.#metrics = metrics;
    for (const write of this.#pending.splice(0)) write(metrics);
    return metrics;
  }
}
