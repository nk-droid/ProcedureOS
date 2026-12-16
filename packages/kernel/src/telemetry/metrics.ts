import {
  AUDIT_KINDS,
  AUDIT_RESULTS,
  DEAD_LETTER_SOURCE_KINDS,
  ERROR_CODES,
  SURFACES,
} from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';
import { INBOUND_SOURCES } from '../inbound/ledger.js';
import { JOB_ATTEMPT_OUTCOMES } from '../jobs/task-wrapper.js';
import { DELIVERY_RESULTS } from '../outbox/delivery.js';
import { PIPELINE_STAGES } from '../pipeline/rejection.js';

/**
 * The metrics catalog (S02 design §8.2, S02-DR-124) and the registry that enforces it. Every
 * series is declared up front with its type, help and labels, and every label with where its
 * values come from: a fixed enum, a sealed registry the process supplies at startup (commands,
 * tasks, consumers, …), or a capped pattern. Defining a catalog is the startup guard: names follow
 * `pos_<area>_<name>_<unit>`, no label names a tenant, account or other identifier, and every label
 * set is finite. At run time a value outside its label's set is recorded as `other`, so a
 * caller cannot add series. The registry writes through a {@link MetricBackend} (prom-client in
 * the control plane); the kernel does not depend on one.
 *
 * {@link KERNEL_METRICS} is the catalog handed to S22 for IF-47 (dashboards and alerts).
 */

/** Recorded in place of a label value outside its label's set. */
export const OTHER_LABEL_VALUE = 'other';

/**
 * Label names no metric may carry (S02-AC-040): tenant, account and aggregate identities are
 * never metric labels (S02-DR-121, S02-DR-126). Any name ending in `_id` is refused as well.
 */
export const DENIED_METRIC_LABELS: readonly string[] = Object.freeze([
  'tenant',
  'tenant_id',
  'account',
  'account_id',
  'aggregate_id',
  'user',
  'principal',
  'installation',
  'cloud',
  'email',
]);

/** Most labels per metric, values per enum or registry label, and distinct values per capped label. */
export const MAX_METRIC_LABELS = 6;
export const MAX_LABEL_VALUES = 500;
export const MAX_LABEL_VALUE_LENGTH = 128;

/** Registries whose sealed contents bound a label; the process supplies them at startup. */
export const LABEL_REGISTRIES = [
  'command',
  'query',
  'task',
  'consumer',
  'event_type',
  'cron',
  'flag',
  'route',
  'fit_reason',
  'inbound_kind',
] as const;
export type LabelRegistry = (typeof LABEL_REGISTRIES)[number];

/** What supplies each registry's values at startup, for the generated catalog doc (IF-47). */
export const LABEL_REGISTRY_SOURCES: Readonly<Record<LabelRegistry, string>> = Object.freeze({
  command: 'Names in the sealed command registry',
  query: 'Names in the sealed query registry',
  task: 'Keys in the sealed task registry',
  consumer: 'Consumer keys in the sealed subscription registry',
  event_type: 'Event types the registered commands may emit',
  cron: 'Keys of the registered cron tasks',
  flag: 'Keys in the feature flag catalog',
  route: 'Public route patterns, plus `unmatched`',
  fit_reason: 'FIT verification failure reasons',
  inbound_kind: 'Kinds in the sealed Forge event registry',
});

/** Where a label's values come from; each is finite. */
export type LabelBound =
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | {
      readonly kind: 'registry';
      readonly registry: LabelRegistry;
      /** Values beyond the registry's, e.g. `unknown` for an unregistered command. */
      readonly extra?: readonly string[];
    }
  | { readonly kind: 'capped'; readonly pattern: RegExp; readonly maxValues: number };

export type MetricLabels = Readonly<Record<string, LabelBound>>;
export type MetricType = 'counter' | 'histogram' | 'gauge';

/**
 * `emitted`: a kernel or control-plane path records it. `pending`: declared (so dashboards and
 * the label guard see it) but its emitter belongs to a later task, named in `source`.
 */
export type MetricStatus = 'emitted' | 'pending';

type SpecBase<T extends MetricType, L extends MetricLabels> = {
  readonly type: T;
  readonly help: string;
  readonly labels: L;
  /** What records the series, for S22's dashboards (IF-47). */
  readonly source: string;
  readonly status: MetricStatus;
};

export type CounterSpec<L extends MetricLabels = MetricLabels> = SpecBase<'counter', L>;
export type HistogramSpec<L extends MetricLabels = MetricLabels> = SpecBase<'histogram', L> & {
  /** Upper bounds in the metric's unit, strictly increasing. */
  readonly buckets: readonly number[];
};
export type GaugeSpec<L extends MetricLabels = MetricLabels> = SpecBase<'gauge', L>;
export type MetricSpec = CounterSpec | HistogramSpec | GaugeSpec;
export type MetricCatalog = Readonly<Record<string, MetricSpec>>;

type Described<L extends MetricLabels> = Omit<SpecBase<MetricType, L>, 'type' | 'status'> & {
  readonly status?: MetricStatus;
};

export function counterMetric<L extends MetricLabels>(spec: Described<L>): CounterSpec<L> {
  return { ...spec, type: 'counter', status: spec.status ?? 'emitted' };
}

export function histogramMetric<L extends MetricLabels>(
  spec: Described<L> & { readonly buckets: readonly number[] },
): HistogramSpec<L> {
  return { ...spec, type: 'histogram', status: spec.status ?? 'emitted' };
}

export function gaugeMetric<L extends MetricLabels>(spec: Described<L>): GaugeSpec<L> {
  return { ...spec, type: 'gauge', status: spec.status ?? 'emitted' };
}

export const enumLabel = (...values: readonly string[]): LabelBound => ({ kind: 'enum', values });
export const registryLabel = (
  registry: LabelRegistry,
  extra: readonly string[] = [],
): LabelBound => ({ kind: 'registry', registry, extra });
export const cappedLabel = (pattern: RegExp, maxValues: number): LabelBound => ({
  kind: 'capped',
  pattern,
  maxValues,
});

// --- the S02 catalog (design §8.2) -------------------------------------------------------------

const REQUEST_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const STAGE_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const JOB_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300];
const DELIVERY_BUCKETS = [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30];
const LAG_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300];

/** `''` when a series has no code or stage (successes). */
const NONE = '';
const COMMAND = registryLabel('command', ['unknown']);
const QUERY = registryLabel('query', ['unknown']);
const TASK = registryLabel('task');
const CONSUMER = registryLabel('consumer');
const EVENT_TYPE = registryLabel('event_type');
const CODE = enumLabel(...ERROR_CODES, NONE);
const STAGE = enumLabel(...PIPELINE_STAGES, NONE);
/** `kernel.<area>.<name>` style invariant names, as `KernelInvariantError.invariant`. */
const INVARIANT = cappedLabel(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+){1,3}$/, 200);

export const COMMAND_RESULTS = ['SUCCEEDED', 'REPLAYED', 'REJECTED'] as const;
export const QUERY_RESULTS = ['SUCCEEDED', 'REJECTED'] as const;
/** `timeout`: no answer within the S9 budget (S02 design §7, `result="timeout"`). */
export const AUTHZ_CALL_RESULTS = ['allow', 'deny', 'error', 'timeout'] as const;
/** The `security.*` log events, upper-cased as S02-DR-008 names `CLIENT_IDENTITY_FIELD`. */
export const SECURITY_SIGNALS = [
  'CLIENT_IDENTITY_FIELD',
  'INVARIANT_VIOLATION',
  'INVALID_EVENT_PAYLOAD',
  'TENANCY_INSTALLATION_NOT_ACCEPTED',
] as const;
/** S02-DR-001 counts `result="rejected"`. */
export const FIT_RESULTS = ['verified', 'rejected'] as const;
/** S02 E-01 counts `result="error"`. */
export const JWKS_REFRESH_RESULTS = ['ok', 'error'] as const;

/**
 * The S02 metrics catalog (design §8.2), keyed by series name. Hand-off to S22 for IF-47: the
 * dashboards and alerts read these names, labels and label sets; `docs/operations/
 * metrics-catalog.md` is generated from it.
 */
export const KERNEL_METRICS = {
  pos_http_requests_total: counterMetric({
    help: 'HTTP requests on the public port, by route pattern and status class.',
    labels: {
      route: registryLabel('route'),
      status_class: enumLabel('1xx', '2xx', '3xx', '4xx', '5xx'),
    },
    source: 'control plane: public HTTP server (onResponse)',
  }),
  pos_http_request_duration_seconds: histogramMetric({
    help: 'HTTP request duration on the public port, by route pattern and status class.',
    labels: {
      route: registryLabel('route'),
      status_class: enumLabel('1xx', '2xx', '3xx', '4xx', '5xx'),
    },
    buckets: REQUEST_BUCKETS,
    source: 'control plane: public HTTP server (onResponse)',
  }),
  pos_fit_verifications_total: counterMetric({
    help: 'Forge invocation token verifications, by result and rejection reason.',
    labels: {
      result: enumLabel(...FIT_RESULTS),
      reason: registryLabel('fit_reason', [NONE]),
    },
    source: 'control plane: S1 authentication',
  }),
  pos_jwks_refresh_total: counterMetric({
    help: 'JWKS refreshes, by result.',
    labels: { result: enumLabel(...JWKS_REFRESH_RESULTS) },
    source: 'control plane: JWKS cache',
  }),
  pos_jwks_keys: gaugeMetric({
    help: 'Keys in the JWKS key set last fetched.',
    labels: {},
    source: 'control plane: JWKS cache',
  }),
  pos_command_total: counterMetric({
    help: 'Commands, by command, result, error code and rejection stage.',
    labels: { command: COMMAND, result: enumLabel(...COMMAND_RESULTS), code: CODE, stage: STAGE },
    source: 'kernel: command bus (CommandBusHooks.onCompleted)',
  }),
  pos_command_duration_seconds: histogramMetric({
    help: 'Command duration, by command and result.',
    labels: { command: COMMAND, result: enumLabel(...COMMAND_RESULTS) },
    buckets: REQUEST_BUCKETS,
    source: 'kernel: command bus (CommandBusHooks.onCompleted)',
  }),
  pos_command_stage_duration_seconds: histogramMetric({
    help: 'Time commands spent in each pipeline stage.',
    labels: { stage: enumLabel(...PIPELINE_STAGES) },
    buckets: STAGE_BUCKETS,
    source: 'kernel: command bus (CommandSummary.stages)',
  }),
  pos_query_total: counterMetric({
    help: 'Queries, by query, result and error code.',
    labels: { query: QUERY, result: enumLabel(...QUERY_RESULTS), code: CODE },
    source: 'kernel: query bus (QueryBusHooks.onCompleted)',
  }),
  pos_query_duration_seconds: histogramMetric({
    help: 'Query duration, by query.',
    labels: { query: QUERY },
    buckets: REQUEST_BUCKETS,
    source: 'kernel: query bus (QueryBusHooks.onCompleted)',
  }),
  pos_idempotency_replays_total: counterMetric({
    help: 'Stored responses replayed for a repeated idempotency key, by command.',
    labels: { command: COMMAND },
    source: 'kernel: command bus (REPLAYED)',
  }),
  pos_idempotency_key_reused_total: counterMetric({
    help: 'Idempotency keys reused with a different request, by command.',
    labels: { command: COMMAND },
    source: 'kernel: command bus (IDEMPOTENCY_KEY_REUSED)',
  }),
  pos_tx_retries_total: counterMetric({
    help: 'Command transactions retried, by reason.',
    labels: { reason: enumLabel('serialization', 'deadlock') },
    source: 'kernel: command bus (CommandBusHooks.onTxRetry)',
  }),
  pos_authz_calls_total: counterMetric({
    help: 'Calls to AuthorizationService.authorize, by result.',
    labels: { result: enumLabel(...AUTHZ_CALL_RESULTS) },
    source: 'control plane: authorization binding (S9); duration is S03 pos_authz_duration_seconds',
  }),
  pos_audit_events_total: counterMetric({
    help: 'Audit rows committed, by kind and result.',
    labels: { kind: enumLabel(...AUDIT_KINDS), result: enumLabel(...AUDIT_RESULTS) },
    source: 'kernel: audit writer (a later S02 task; rows are counted on commit)',
    status: 'pending',
  }),
  pos_audit_payload_rejected_total: counterMetric({
    help: 'Audit payloads omitted because their schema rejected them (non-strict environments), by action.',
    labels: { action: cappedLabel(/^[a-z][A-Za-z0-9._]{0,79}$/, 200) },
    source: 'kernel: audit writer (onPayloadRejected)',
  }),
  pos_audit_rejection_write_failures_total: counterMetric({
    help: 'Rejections whose audit row and event could not be written.',
    labels: {},
    source: 'kernel: command bus (onRejectionWriteFailed)',
  }),
  pos_audit_default_partition_rows: gaugeMetric({
    help: 'Rows in the DEFAULT audit partition (capped at 100,000); any row needs an operator.',
    labels: {},
    source: 'worker: kernel.partitions.ensure',
  }),
  pos_outbox_pending: gaugeMetric({
    help: 'Outbox events waiting to be published.',
    labels: {},
    source: 'worker: outbox publisher backlog probe',
  }),
  pos_outbox_oldest_pending_age_seconds: gaugeMetric({
    help: 'Age of the oldest outbox event waiting to be published.',
    labels: {},
    source: 'worker: outbox publisher backlog probe',
  }),
  pos_outbox_published_total: counterMetric({
    help: 'Outbox events published to their subscribers, by event type.',
    labels: { event_type: EVENT_TYPE },
    source: 'kernel: outbox publisher (onBatch)',
  }),
  pos_outbox_fanout_failures_total: counterMetric({
    help: 'Outbox fan-outs that failed and were retried or dead-lettered, by event type.',
    labels: { event_type: EVENT_TYPE },
    source: 'kernel: outbox publisher (onBatch)',
  }),
  pos_outbox_publish_lag_seconds: histogramMetric({
    help: 'Time from an outbox insert to its publication.',
    labels: {},
    buckets: LAG_BUCKETS,
    source: 'kernel: outbox publisher (onBatch)',
  }),
  pos_event_deliveries_total: counterMetric({
    help: 'Event delivery attempts, by consumer and result.',
    labels: { consumer: CONSUMER, result: enumLabel(...DELIVERY_RESULTS) },
    source: 'kernel: delivery task (DeliveryHooks.onDelivered)',
  }),
  pos_event_delivery_duration_seconds: histogramMetric({
    help: 'Event delivery attempt duration, by consumer and result.',
    labels: { consumer: CONSUMER, result: enumLabel(...DELIVERY_RESULTS) },
    buckets: DELIVERY_BUCKETS,
    source: 'kernel: delivery task (DeliveryHooks.onDelivered)',
  }),
  pos_event_duplicates_total: counterMetric({
    help: 'Deliveries of an event the consumer had already received, by consumer.',
    labels: { consumer: CONSUMER },
    source: 'kernel: delivery task (DUPLICATE)',
  }),
  pos_event_stale_ignored_total: counterMetric({
    help: 'Deliveries ignored for a revision at or below the last one processed, by consumer.',
    labels: { consumer: CONSUMER },
    source: 'kernel: delivery task (STALE)',
  }),
  pos_inbound_events_total: counterMetric({
    help: 'Inbound events received, by source, event kind and result.',
    labels: {
      source: enumLabel(...INBOUND_SOURCES),
      event_kind: registryLabel('inbound_kind'),
      result: enumLabel('ACCEPTED', 'DUPLICATE', 'REJECTED'),
    },
    source: 'control plane: Forge event ingress (POST /v1/events/forge/{eventKind})',
  }),
  pos_jobs_total: counterMetric({
    help: 'Job attempts, by task and result.',
    labels: { task: TASK, result: enumLabel(...JOB_ATTEMPT_OUTCOMES) },
    source: 'kernel: task wrapper (JobHooks.onAttemptFinished)',
  }),
  pos_job_duration_seconds: histogramMetric({
    help: 'Job attempt duration, by task.',
    labels: { task: TASK },
    buckets: JOB_BUCKETS,
    source: 'kernel: task wrapper (JobHooks.onAttemptFinished)',
  }),
  pos_job_pickup_delay_seconds: histogramMetric({
    help: 'Time from a job becoming due to its attempt starting, by task.',
    labels: { task: TASK },
    buckets: JOB_BUCKETS,
    source: 'kernel: task wrapper (JobHooks.onAttemptStarted)',
  }),
  pos_jobs_retried_total: counterMetric({
    help: 'Job retries scheduled, by task.',
    labels: { task: TASK },
    source: 'kernel: task wrapper (RETRY_SCHEDULED)',
  }),
  pos_jobs_dead_lettered_total: counterMetric({
    help: 'Jobs handed to the dead-letter queue, by task.',
    labels: { task: TASK },
    source: 'kernel: task wrapper (DEAD_LETTERED)',
  }),
  pos_dlq_open_items: gaugeMetric({
    help: 'Open dead-letter items, by source kind.',
    labels: { source_kind: enumLabel(...DEAD_LETTER_SOURCE_KINDS) },
    source: 'worker: dead-letter gauge probe (a later S02 task)',
    status: 'pending',
  }),
  pos_worker_recovered_jobs_total: counterMetric({
    help: 'Jobs released by the crash-recovery sweeper after their worker died.',
    labels: {},
    source: 'worker: kernel.workers.sweep',
  }),
  pos_cron_executions_total: counterMetric({
    help: 'Cron ticks whose job started, by cron key.',
    labels: { key: registryLabel('cron') },
    source: 'worker: job runner cron hooks',
  }),
  pos_publisher_heartbeat_age_seconds: gaugeMetric({
    help: 'Seconds since the outbox publisher last committed a batch.',
    labels: {},
    source: 'worker: outbox publisher (read at scrape)',
  }),
  pos_rate_limited_total: counterMetric({
    help: 'Requests refused by a rate limit, by bucket scope and surface.',
    labels: { scope: enumLabel('tenant', 'principal', 'surface'), surface: enumLabel(...SURFACES) },
    source: 'control plane: S2 rate limiter (a later S02 task)',
    status: 'pending',
  }),
  pos_security_signals_total: counterMetric({
    help: 'Security signals, by signal.',
    labels: { signal: enumLabel(...SECURITY_SIGNALS) },
    source: 'control plane: security.* logs',
  }),
  pos_kernel_invariant_violations_total: counterMetric({
    help: 'Kernel invariant violations (code defects), by invariant.',
    labels: { invariant: INVARIANT },
    source: 'kernel: buses, task wrapper, publisher and delivery (onInvariant)',
  }),
  pos_source_blob_integrity_failures_total: counterMetric({
    help: 'Snapshot blobs whose bytes failed their content hash on read, by blob kind.',
    labels: { kind: enumLabel('raw', 'norm') },
    source: 'control plane: source snapshot blob store (S04)',
  }),
  pos_db_pool_in_use: gaugeMetric({
    help: 'Pooled connections checked out, by pool.',
    labels: { pool: enumLabel('app', 'kernel', 'worker') },
    source: 'kernel: database pools (a later S02 task)',
    status: 'pending',
  }),
  pos_db_pool_waiting: gaugeMetric({
    help: 'Callers waiting for a pooled connection, by pool.',
    labels: { pool: enumLabel('app', 'kernel', 'worker') },
    source: 'kernel: database pools (a later S02 task)',
    status: 'pending',
  }),
  pos_db_errors_total: counterMetric({
    help: 'Database errors, by SQLSTATE class.',
    labels: { sqlstate_class: cappedLabel(/^[0-9A-Z]{2}$/, 64) },
    source: 'kernel: database error mapping (a later S02 task)',
    status: 'pending',
  }),
  pos_log_fields_dropped_total: counterMetric({
    help: 'Log fields dropped by the allow-list (S02-DR-120).',
    labels: {},
    source: 'kernel: logger (onFieldsDropped)',
  }),
  pos_clock_regressions_total: counterMetric({
    help: 'Wall-clock readings earlier than the previous one.',
    labels: {},
    source: 'kernel: system clock (onRegression)',
  }),
  pos_flag_cache_invalidations_total: counterMetric({
    help: 'Flag cache evictions on NOTIFY pos_flags.',
    labels: {},
    source: 'control plane: flag change listener',
  }),
  pos_flag_expired_total: counterMetric({
    help: 'Flag evaluations that fell back past an expired flag or override, by flag key.',
    labels: { key: registryLabel('flag') },
    source: 'control plane: flag cache',
  }),
  pos_flag_cache_listener_up: gaugeMetric({
    help: 'Whether the flag cache hears pos_flags (1) or relies on its TTL alone (0).',
    labels: {},
    source: 'control plane: flag change listener (beyond design §8.2)',
  }),
  pos_event_loop_lag_seconds: gaugeMetric({
    help: 'Event-loop delay p99 over the last 10 s window.',
    labels: {},
    source: 'control plane: event-loop monitor (read at scrape)',
  }),
} as const satisfies MetricCatalog;

export type KernelMetricName = keyof typeof KERNEL_METRICS;

// --- the guard ---------------------------------------------------------------------------------

const METRIC_NAME = /^pos_[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const LABEL_NAME = /^[a-z][a-z0-9_]{0,63}$/;
/** Reserved by the Prometheus exposition format. */
const RESERVED_LABELS = new Set(['le', 'quantile']);
const DENIED_LABELS = new Set(DENIED_METRIC_LABELS);

/** Why `name` may not be a label name, or `null` (S02-AC-040). */
export function labelNameProblem(name: string): string | null {
  if (!LABEL_NAME.test(name)) return 'is not a snake_case label name';
  if (DENIED_LABELS.has(name) || name === 'id' || name.endsWith('_id')) {
    return 'names an identity; tenants, accounts and IDs are never labels';
  }
  if (RESERVED_LABELS.has(name)) return 'is reserved by Prometheus';
  return null;
}

/** Why `name` breaks `pos_<area>_<name>_<unit>` for its type, or `null` (S02-DR-124). */
export function metricNameProblem(name: string, type: MetricType): string | null {
  if (!METRIC_NAME.test(name)) return 'does not follow pos_<area>_<name>_<unit>';
  switch (type) {
    case 'counter':
      return name.endsWith('_total') ? null : 'is a counter not ending in _total';
    case 'histogram':
      return /_(seconds|bytes)$/.test(name) ? null : 'is a histogram not in _seconds or _bytes';
    case 'gauge':
      return name.endsWith('_total') ? 'is a gauge ending in _total' : null;
  }
}

function boundProblem(bound: LabelBound, supplied: ReadonlySet<LabelRegistry>): string | null {
  switch (bound.kind) {
    case 'enum': {
      if (bound.values.length === 0) return 'has no values';
      return valuesProblem(bound.values);
    }
    case 'registry':
      if (!supplied.has(bound.registry)) {
        return `takes its values from the ${bound.registry} registry, which was not supplied`;
      }
      return valuesProblem(bound.extra ?? []);
    case 'capped':
      if (!Number.isInteger(bound.maxValues) || bound.maxValues < 1) return 'has no cap';
      return bound.maxValues > MAX_LABEL_VALUES
        ? `is capped above ${String(MAX_LABEL_VALUES)} values`
        : null;
  }
}

function valuesProblem(values: readonly string[]): string | null {
  if (values.length > MAX_LABEL_VALUES) return `has over ${String(MAX_LABEL_VALUES)} values`;
  const long = values.find((value) => value.length > MAX_LABEL_VALUE_LENGTH);
  return long === undefined ? null : 'has a value over 128 characters';
}

/**
 * Every way `catalog` breaks the catalog rules (S02-DR-124, S02-AC-040), as `<name>: <problem>`.
 * `supplied` names the registries whose values the process provides; `defined` holds names
 * already defined (a name is defined once).
 */
export function metricCatalogProblems(
  catalog: MetricCatalog,
  supplied: ReadonlySet<LabelRegistry> = new Set(LABEL_REGISTRIES),
  defined: ReadonlySet<string> = new Set(),
): string[] {
  const problems: string[] = [];
  for (const [name, spec] of Object.entries(catalog)) {
    const report = (problem: string) => problems.push(`${name}: ${problem}`);
    if (defined.has(name)) report('is already defined');
    const nameProblem = metricNameProblem(name, spec.type);
    if (nameProblem !== null) report(nameProblem);
    if (spec.help.trim() === '') report('has no help text');
    const labels = Object.entries(spec.labels);
    if (labels.length > MAX_METRIC_LABELS) {
      report(`has over ${String(MAX_METRIC_LABELS)} labels`);
    }
    for (const [label, bound] of labels) {
      const labelProblem = labelNameProblem(label);
      if (labelProblem !== null) report(`label ${label} ${labelProblem}`);
      const unbounded = boundProblem(bound, supplied);
      if (unbounded !== null) report(`label ${label} ${unbounded}`);
    }
    if (spec.type === 'histogram') {
      const { buckets } = spec;
      const increasing = buckets.every(
        (bound, i) => bound > 0 && (i === 0 || bound > (buckets[i - 1] ?? 0)),
      );
      if (buckets.length === 0 || !increasing)
        report('has buckets that are not strictly increasing');
    }
  }
  return problems;
}

// --- the registry ------------------------------------------------------------------------------

/** One series' label values, after normalization. */
export type MetricSeries = Readonly<Record<string, string>>;

/** Where series are recorded; the control plane binds prom-client. */
export type MetricBackend = {
  counter(
    name: string,
    spec: CounterSpec,
  ): {
    inc(series: MetricSeries, value: number): void;
  };
  histogram(
    name: string,
    spec: HistogramSpec,
  ): {
    observe(series: MetricSeries, value: number): void;
    /** Creates the series with zero observations. */
    zero(series: MetricSeries): void;
  };
  gauge(
    name: string,
    spec: GaugeSpec,
  ): {
    set(series: MetricSeries, value: number): void;
    /** `read` runs before each scrape, to `set` values read on demand. */
    onCollect(read: () => void): void;
  };
};

type LabelValues<L extends MetricLabels> = { readonly [K in keyof L]: string };

export type CounterHandle<L extends MetricLabels> = {
  inc(labels: LabelValues<L>, value?: number): void;
};
export type HistogramHandle<L extends MetricLabels> = {
  /** `value` in the metric's unit (seconds or bytes). */
  observe(labels: LabelValues<L>, value: number): void;
  zero(labels: LabelValues<L>): void;
};
export type GaugeHandle<L extends MetricLabels> = {
  set(labels: LabelValues<L>, value: number): void;
  onCollect(read: () => void): void;
};

type HandleOf<S extends MetricSpec> =
  S extends HistogramSpec<infer L>
    ? HistogramHandle<L>
    : S extends GaugeSpec<infer L>
      ? GaugeHandle<L>
      : S extends CounterSpec<infer L>
        ? CounterHandle<L>
        : never;

export type MetricHandles<C extends MetricCatalog> = { readonly [N in keyof C]: HandleOf<C[N]> };

/** The handles of {@link KERNEL_METRICS}. */
export type KernelMetrics = MetricHandles<typeof KERNEL_METRICS>;

export type MetricRegistryOptions = {
  readonly backend: MetricBackend;
  /**
   * The values of every registry a defined label draws from: sealed registries' names. Defining
   * a catalog with a label whose registry is missing fails: its label set would not be finite.
   */
  readonly labelValues: Readonly<Partial<Record<LabelRegistry, readonly string[]>>>;
};

type Normalize = (value: string) => string;

/**
 * Defines catalogs over a backend. {@link MetricRegistry.define} is the startup guard: it throws
 * `KernelInvariantError` (`telemetry.metric_catalog`) listing every problem, before any series is
 * created. Recording never throws.
 */
export class MetricRegistry {
  readonly #backend: MetricBackend;
  readonly #values: ReadonlyMap<LabelRegistry, ReadonlySet<string>>;
  readonly #defined = new Set<string>();

  constructor(options: MetricRegistryOptions) {
    this.#backend = options.backend;
    const values = new Map<LabelRegistry, ReadonlySet<string>>();
    for (const registry of LABEL_REGISTRIES) {
      const supplied = options.labelValues[registry];
      if (supplied !== undefined) values.set(registry, new Set(supplied));
    }
    this.#values = values;
  }

  /** Names defined so far. */
  get names(): readonly string[] {
    return [...this.#defined];
  }

  /** The supplied values of `registry`; empty when it was not supplied. */
  labelValues(registry: LabelRegistry): readonly string[] {
    return [...(this.#values.get(registry) ?? [])];
  }

  define<C extends MetricCatalog>(catalog: C): MetricHandles<C> {
    const problems = metricCatalogProblems(catalog, new Set(this.#values.keys()), this.#defined);
    for (const [registry, values] of this.#values) {
      const problem = valuesProblem([...values]);
      if (problem !== null) problems.push(`registry ${registry} ${problem}`);
    }
    if (problems.length > 0) {
      throw new KernelInvariantError(
        'telemetry.metric_catalog',
        `${String(problems.length)} metric catalog problem(s): ${problems.join('; ')}`,
      );
    }
    const handles: Record<string, unknown> = {};
    for (const [name, spec] of Object.entries(catalog)) {
      this.#defined.add(name);
      handles[name] = this.#handle(name, spec);
    }
    return handles as MetricHandles<C>;
  }

  #handle(name: string, spec: MetricSpec): unknown {
    const normalize = this.#normalizer(spec.labels);
    switch (spec.type) {
      case 'counter': {
        const sink = this.#backend.counter(name, spec);
        return {
          inc: (labels: MetricSeries, value = 1) => {
            if (!Number.isFinite(value) || value < 0) return;
            safely(() => {
              sink.inc(normalize(labels), value);
            });
          },
        };
      }
      case 'histogram': {
        const sink = this.#backend.histogram(name, spec);
        return {
          observe: (labels: MetricSeries, value: number) => {
            if (!Number.isFinite(value)) return;
            safely(() => {
              sink.observe(normalize(labels), Math.max(0, value));
            });
          },
          zero: (labels: MetricSeries) => {
            safely(() => {
              sink.zero(normalize(labels));
            });
          },
        };
      }
      case 'gauge': {
        const sink = this.#backend.gauge(name, spec);
        return {
          set: (labels: MetricSeries, value: number) => {
            if (Number.isNaN(value)) return;
            safely(() => {
              sink.set(normalize(labels), value);
            });
          },
          onCollect: (read: () => void) => {
            sink.onCollect(() => {
              safely(read);
            });
          },
        };
      }
    }
  }

  /** Maps each label to a value within its set, `other` otherwise; drops unknown labels. */
  #normalizer(labels: MetricLabels): (series: MetricSeries) => MetricSeries {
    const entries = Object.entries(labels).map(
      ([label, bound]) => [label, this.#bounded(bound)] as const,
    );
    return (series) => {
      const out: Record<string, string> = {};
      for (const [label, normalize] of entries) {
        const value = series[label];
        out[label] = typeof value === 'string' ? normalize(value) : OTHER_LABEL_VALUE;
      }
      return out;
    };
  }

  #bounded(bound: LabelBound): Normalize {
    switch (bound.kind) {
      case 'enum': {
        const allowed = new Set(bound.values);
        return (value) => (allowed.has(value) ? value : OTHER_LABEL_VALUE);
      }
      case 'registry': {
        const allowed = new Set([
          ...(this.#values.get(bound.registry) ?? []),
          ...(bound.extra ?? []),
        ]);
        return (value) => (allowed.has(value) ? value : OTHER_LABEL_VALUE);
      }
      case 'capped': {
        const seen = new Set<string>();
        return (value) => {
          if (seen.has(value)) return value;
          if (seen.size >= bound.maxValues || value.length > MAX_LABEL_VALUE_LENGTH) {
            return OTHER_LABEL_VALUE;
          }
          if (!bound.pattern.test(value)) return OTHER_LABEL_VALUE;
          seen.add(value);
          return value;
        };
      }
    }
  }
}

/** Telemetry must never fail the work it observes. */
function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    // Ignored: metrics only observe.
  }
}

// --- registry-driven series (NFR-MAINT-003) ----------------------------------------------------

/** What a process runs: the names whose success, failure and latency series it pre-creates. */
export type RegisteredOperations = {
  readonly commands?: readonly string[];
  readonly queries?: readonly string[];
  readonly tasks?: readonly string[];
  readonly consumers?: readonly string[];
};

/** The results of each operation kind pre-created as zero series. */
export const SEEDED_RESULTS = {
  command: ['SUCCEEDED', 'REJECTED'],
  query: ['SUCCEEDED', 'REJECTED'],
  task: ['SUCCEEDED', 'RETRY_SCHEDULED', 'DEAD_LETTERED'],
  consumer: ['PROCESSED', 'FAILED'],
} as const;

/**
 * Creates the success, failure and latency series of every registered command, query, task and
 * consumer at zero (NFR-MAINT-003, S02-AC-040), so each is scraped, alerted on and charted before
 * its first run. A rejected command's series carries no code or stage until a rejection records
 * one.
 */
export function seedOperationSeries(
  metrics: KernelMetrics,
  operations: RegisteredOperations,
): void {
  for (const command of operations.commands ?? []) {
    for (const result of SEEDED_RESULTS.command) {
      metrics.pos_command_total.inc({ command, result, code: NONE, stage: NONE }, 0);
      metrics.pos_command_duration_seconds.zero({ command, result });
    }
  }
  for (const query of operations.queries ?? []) {
    for (const result of SEEDED_RESULTS.query) {
      metrics.pos_query_total.inc({ query, result, code: NONE }, 0);
    }
    metrics.pos_query_duration_seconds.zero({ query });
  }
  for (const task of operations.tasks ?? []) {
    for (const result of SEEDED_RESULTS.task) metrics.pos_jobs_total.inc({ task, result }, 0);
    metrics.pos_job_duration_seconds.zero({ task });
  }
  for (const consumer of operations.consumers ?? []) {
    for (const result of SEEDED_RESULTS.consumer) {
      metrics.pos_event_deliveries_total.inc({ consumer, result }, 0);
      metrics.pos_event_delivery_duration_seconds.zero({ consumer, result });
    }
  }
}

// --- in-memory backend -------------------------------------------------------------------------

/** One recorded series of {@link MemoryMetricBackend}. */
export type RecordedSeries = {
  readonly labels: MetricSeries;
  /** Counter and gauge value; histogram sum. */
  readonly value: number;
  /** Histogram observations. */
  readonly count: number;
};

const seriesKey = (series: MetricSeries): string =>
  Object.keys(series)
    .sort()
    .map((label) => `${label}=${series[label] ?? ''}`)
    .join(',');

/**
 * A {@link MetricBackend} that keeps series in memory, for tests and tooling (catalog conformance
 * without prom-client).
 */
export class MemoryMetricBackend implements MetricBackend {
  readonly #series = new Map<string, Map<string, RecordedSeries>>();
  readonly #types = new Map<string, MetricType>();
  readonly #readers: (() => void)[] = [];

  /** Defined metric names. */
  get names(): readonly string[] {
    return [...this.#types.keys()];
  }

  typeOf(name: string): MetricType | undefined {
    return this.#types.get(name);
  }

  /** The series of `name` after running the gauges' collect readers. */
  series(name: string): readonly RecordedSeries[] {
    this.collect();
    return [...(this.#series.get(name)?.values() ?? [])];
  }

  collect(): void {
    for (const read of this.#readers) read();
  }

  counter(name: string): ReturnType<MetricBackend['counter']> {
    this.#define(name, 'counter');
    return {
      inc: (series, value) => {
        this.#add(name, series, value, 0);
      },
    };
  }

  histogram(name: string): ReturnType<MetricBackend['histogram']> {
    this.#define(name, 'histogram');
    return {
      observe: (series, value) => {
        this.#add(name, series, value, 1);
      },
      zero: (series) => {
        this.#add(name, series, 0, 0);
      },
    };
  }

  gauge(name: string): ReturnType<MetricBackend['gauge']> {
    this.#define(name, 'gauge');
    return {
      set: (series, value) => {
        this.#table(name).set(seriesKey(series), { labels: series, value, count: 0 });
      },
      onCollect: (read) => {
        this.#readers.push(read);
      },
    };
  }

  #define(name: string, type: MetricType): void {
    this.#types.set(name, type);
    this.#series.set(name, new Map());
  }

  #table(name: string): Map<string, RecordedSeries> {
    const table = this.#series.get(name);
    if (table === undefined) throw new Error(`${name} is not defined`);
    return table;
  }

  #add(name: string, series: MetricSeries, value: number, count: number): void {
    const table = this.#table(name);
    const key = seriesKey(series);
    const known = table.get(key);
    table.set(key, {
      labels: series,
      value: (known?.value ?? 0) + value,
      count: (known?.count ?? 0) + count,
    });
  }
}
