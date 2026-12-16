import http from 'node:http';
import https from 'node:https';
import { SpanKind, SpanStatusCode, TraceFlags, context, trace } from '@opentelemetry/api';
import type { Context, Link, Span, SpanContext } from '@opentelemetry/api';
import type * as TraceSdk from '@opentelemetry/sdk-trace';
import type { Sampler, SpanExporter } from '@opentelemetry/sdk-trace';
import pg from 'pg';
import { redactingExporter } from './span-redaction.js';

/**
 * Kernel tracing (S02 design §8.3; T02-041). The kernel opens one span per command, query, job
 * attempt, outbox batch and event delivery through {@link inSpan}; attributes are allow-listed
 * ({@link SPAN_ATTRIBUTE_NAMES}): `tenantId` is never one, as traces leave the tenant boundary, and
 * the correlation ID joins a trace to logs. A job stores the scheduling span's W3C `traceparent` in
 * `__pos.traceparent`; its attempts start their own trace linked to it, so a job, and a delivery
 * through the publish batch that scheduled it, leads back to the producer.
 *
 * Without {@link startTracing} every span is a no-op and no `traceparent` is stored. Spans are
 * exported in the background: an unreachable collector drops them and never slows a request.
 */

export const TRACER_NAME = '@procedureos/kernel';

export const KERNEL_SPANS = [
  'pos.command',
  'pos.query',
  'pos.job',
  'pos.outbox.publish',
  'pos.event.deliver',
] as const;
export type KernelSpanName = (typeof KERNEL_SPANS)[number];

/** The attributes a kernel span may carry; any other key is dropped. */
export const SPAN_ATTRIBUTE_NAMES = [
  'pos.command',
  'pos.query',
  'pos.task',
  'pos.attempt',
  'pos.result',
  'pos.code',
  'pos.stage.failed',
  'pos.surface',
  'pos.principal_type',
  'pos.correlation_id',
  'pos.batch_size',
  'pos.consumer',
  'pos.event_type',
  'pos.duplicate',
  'error.type',
] as const;
export type SpanAttributeName = (typeof SPAN_ATTRIBUTE_NAMES)[number];
export type SpanAttributeValue = string | number | boolean;
export type SpanAttributes = Readonly<
  Partial<Record<SpanAttributeName, SpanAttributeValue | undefined>>
>;

/** Longer string attribute values are cut to this many characters. */
export const MAX_SPAN_ATTRIBUTE_LENGTH = 128;

const ALLOWED_ATTRIBUTES: ReadonlySet<string> = new Set(SPAN_ATTRIBUTE_NAMES);

/** Version 00 of W3C Trace Context; the flags byte is kept as given. */
export const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const INVALID_TRACE_ID = '0'.repeat(32);
const INVALID_SPAN_ID = '0'.repeat(16);

/** The allow-listed, defined attributes of `attributes`, strings cut to the maximum length. */
export function spanAttributes(attributes: SpanAttributes): Record<string, SpanAttributeValue> {
  const allowed: Record<string, SpanAttributeValue> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || !ALLOWED_ATTRIBUTES.has(key)) continue;
    allowed[key] =
      typeof value === 'string' && value.length > MAX_SPAN_ATTRIBUTE_LENGTH
        ? value.slice(0, MAX_SPAN_ATTRIBUTE_LENGTH)
        : value;
  }
  return allowed;
}

/** What a kernel span's owner may do with it. */
export type KernelSpan = {
  /** Adds allow-listed attributes; other keys are dropped. */
  set(attributes: SpanAttributes): void;
  /**
   * Marks the span failed. `error.type` records a string as given (an error code) and an error's
   * class name; never a message, which may carry request data.
   */
  fail(error: unknown): void;
};

export type KernelSpanOptions = {
  readonly attributes?: SpanAttributes;
  /**
   * The producer's `traceparent` (`__pos.traceparent`): the span starts a new trace linked to it.
   * A malformed value is ignored.
   */
  readonly linkTo?: string | undefined;
  /** Starts a new trace even inside an active span (a job attempt). Implied by `linkTo`. */
  readonly root?: boolean;
  readonly kind?: 'internal' | 'consumer';
};

/** The class name of `error`, for `error.type`. */
export function errorType(error: unknown): string {
  if (error instanceof Error) return error.name || 'Error';
  return typeof error;
}

function kernelSpan(span: Span): KernelSpan {
  return {
    set(attributes) {
      if (span.isRecording()) span.setAttributes(spanAttributes(attributes));
    },
    fail(error) {
      if (!span.isRecording()) return;
      span.setAttributes(
        spanAttributes({ 'error.type': typeof error === 'string' ? error : errorType(error) }),
      );
      span.setStatus({ code: SpanStatusCode.ERROR });
    },
  };
}

/**
 * Runs `fn` in a new active span `name`, ended when `fn` settles; a rejection marks the span failed
 * and is rethrown. Without a registered tracer provider the span is a no-op.
 */
export async function inSpan<T>(
  name: KernelSpanName,
  options: KernelSpanOptions,
  fn: (span: KernelSpan) => Promise<T>,
): Promise<T> {
  const link = options.linkTo === undefined ? undefined : traceparentLink(options.linkTo);
  const root = options.root === true || options.linkTo !== undefined;
  const parent = root ? trace.deleteSpan(context.active()) : context.active();
  const tracer = trace.getTracer(TRACER_NAME);
  return tracer.startActiveSpan(
    name,
    {
      kind: options.kind === 'consumer' ? SpanKind.CONSUMER : SpanKind.INTERNAL,
      attributes: spanAttributes(options.attributes ?? {}),
      links: link === undefined ? [] : [link],
      root,
    },
    parent,
    async (span) => {
      try {
        return await fn(kernelSpan(span));
      } catch (error) {
        kernelSpan(span).fail(error);
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

function isSampled(spanContext: SpanContext): boolean {
  return (spanContext.traceFlags & TraceFlags.SAMPLED) !== 0;
}

function isValid(spanContext: SpanContext): boolean {
  return spanContext.traceId !== INVALID_TRACE_ID && spanContext.spanId !== INVALID_SPAN_ID;
}

/**
 * The active span's W3C `traceparent`, for `__pos.traceparent`; `undefined` unless a span is
 * active and sampled, so an unsampled request stores nothing.
 */
export function currentTraceparent(active: Context = context.active()): string | undefined {
  const spanContext = trace.getSpanContext(active);
  if (spanContext === undefined || !isValid(spanContext) || !isSampled(spanContext)) {
    return undefined;
  }
  return `00-${spanContext.traceId}-${spanContext.spanId}-01`;
}

/** The active sampled span's IDs, as the `traceId` and `spanId` log fields; empty otherwise. */
export function traceLogFields(active: Context = context.active()): {
  traceId?: string;
  spanId?: string;
} {
  const spanContext = trace.getSpanContext(active);
  if (spanContext === undefined || !isValid(spanContext) || !isSampled(spanContext)) return {};
  return { traceId: spanContext.traceId, spanId: spanContext.spanId };
}

/** A span link to the producer `traceparent` names; `undefined` when it is malformed. */
export function traceparentLink(traceparent: string): Link | undefined {
  const match = TRACEPARENT_PATTERN.exec(traceparent);
  if (match === null) return undefined;
  const [, traceId = '', spanId = '', flags = '00'] = match;
  const spanContext: SpanContext = {
    traceId,
    spanId,
    traceFlags: Number.parseInt(flags, 16) & TraceFlags.SAMPLED,
    isRemote: true,
  };
  return isValid(spanContext) ? { context: spanContext } : undefined;
}

export type TracingOptions = {
  /** `service.name`, e.g. `procedureos-control-plane`. */
  readonly serviceName: string;
  /** The process role (`api`, `worker`), as `service.instance.role`. */
  readonly role: string;
  readonly version: string;
  /** `POS_ENV`, as `deployment.environment.name`. */
  readonly environment: string;
  /**
   * `OTEL_EXPORTER_OTLP_ENDPOINT`: the OTLP/HTTP base URL; spans go to `<endpoint>/v1/traces`.
   * Unset (and no `exporter`): tracing stays off and nothing is exported.
   */
  readonly endpoint?: string | undefined;
  /** `OTEL_TRACES_SAMPLER_RATIO`: the share of new traces recorded; `0` records nothing. */
  readonly samplerRatio: number;
  /** Replaces the OTLP exporter (tests). */
  readonly exporter?: SpanExporter | undefined;
  /** Bound on one export, default {@link EXPORT_TIMEOUT_MS}. */
  readonly exportTimeoutMs?: number;
  /** Delay between batch exports, default 5 s; tests shorten it. */
  readonly exportDelayMs?: number;
};

export type Tracing = {
  readonly enabled: boolean;
  /** Exports the spans ended so far; never rejects. */
  flush(): Promise<void>;
  /**
   * Exports what is pending, at most `timeoutMs` (default {@link SHUTDOWN_TIMEOUT_MS}), then
   * unregisters the provider and the instrumentations; never rejects.
   */
  shutdown(timeoutMs?: number): Promise<void>;
};

export const EXPORT_TIMEOUT_MS = 5_000;
export const SHUTDOWN_TIMEOUT_MS = 3_000;
/** Spans waiting for export beyond this are dropped. */
export const MAX_QUEUED_SPANS = 2_048;
/** Probes and scrapes on these paths start no trace. */
export const UNTRACED_PATHS: ReadonlySet<string> = new Set(['/v1/health', '/v1/ready', '/metrics']);

const DISABLED: Tracing = {
  enabled: false,
  flush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

/** `<endpoint>/v1/traces`, as the OTLP specification derives the signal URL from the base. */
export function tracesUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, '')}/v1/traces`;
}

/**
 * Ratio sampling for new traces, parents decide for their children; a root span linked to a
 * sampled producer (a job attempt) is sampled too, so a sampled command's jobs are. Ratio `0`
 * records nothing at all.
 */
export function kernelSampler(ratio: number, sdk: typeof TraceSdk): Sampler {
  if (ratio <= 0) return new sdk.AlwaysOffSampler();
  const parentBased = new sdk.ParentBasedSampler({
    root: new sdk.TraceIdRatioBasedSampler(Math.min(ratio, 1)),
  });
  return {
    shouldSample(active, traceId, spanName, spanKind, attributes, links) {
      if (
        trace.getSpanContext(active) === undefined &&
        links.some((link) => isValid(link.context) && isSampled(link.context))
      ) {
        return { decision: sdk.SamplingDecision.RECORD_AND_SAMPLED };
      }
      return parentBased.shouldSample(active, traceId, spanName, spanKind, attributes, links);
    },
    toString: () => `KernelSampler{ratio=${String(ratio)}}`,
  };
}

async function settleWithin(work: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref();
  });
  try {
    await Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Starts the OpenTelemetry Node SDK for this process: the kernel spans, plus `pg` (no statement
 * values), incoming `http` (probes excepted) and outgoing `undici`/`http` spans inside a kernel
 * span. Every span is exported through an attribute allow-list, without status or exception
 * messages (`span-redaction.ts`; S02-DR-121, S02-DR-123). Outgoing requests carry no `traceparent` header and incoming ones are not trusted as a
 * parent: no propagator is registered. Call it once, before serving; with neither `endpoint` nor
 * `exporter` it returns a disabled handle and loads nothing.
 *
 * The bundled image has no `node_modules` for require hooks to patch, so the `pg`, `http` and
 * `https` modules this process uses are patched in place.
 */
export async function startTracing(options: TracingOptions): Promise<Tracing> {
  if (options.endpoint === undefined && options.exporter === undefined) return DISABLED;
  const [
    { NodeSDK },
    traceSdk,
    { resourceFromAttributes },
    { HttpInstrumentation },
    { PgInstrumentation },
    { UndiciInstrumentation },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/sdk-trace'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-pg'),
    import('@opentelemetry/instrumentation-undici'),
  ]);
  const exportTimeoutMillis = options.exportTimeoutMs ?? EXPORT_TIMEOUT_MS;
  let exporter = options.exporter;
  if (exporter === undefined) {
    const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http');
    exporter = new OTLPTraceExporter({
      url: tracesUrl(options.endpoint ?? ''),
      timeoutMillis: exportTimeoutMillis,
    });
  }

  const httpInstrumentation = new HttpInstrumentation({
    ignoreIncomingRequestHook: (request) =>
      UNTRACED_PATHS.has((request.url ?? '').split('?', 1)[0] ?? ''),
    requireParentforOutgoingSpans: true,
  });
  const pgInstrumentation = new PgInstrumentation({
    enhancedDatabaseReporting: false,
    requireParentSpan: true,
    ignoreConnectSpans: true,
    addSqlCommenterCommentToQueries: false,
  });
  const undiciInstrumentation = new UndiciInstrumentation({ requireParentforSpans: true });
  const instrumentations = [httpInstrumentation, pgInstrumentation, undiciInstrumentation];

  const processor = new traceSdk.BatchSpanProcessor({
    exporter: redactingExporter(exporter, TRACER_NAME, ALLOWED_ATTRIBUTES),
    maxQueueSize: MAX_QUEUED_SPANS,
    exportTimeoutMillis,
    ...(options.exportDelayMs === undefined ? {} : { scheduledDelayMillis: options.exportDelayMs }),
  });
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      'service.name': options.serviceName,
      'service.version': options.version,
      'service.instance.role': options.role,
      'deployment.environment.name': options.environment,
    }),
    autoDetectResources: false,
    textMapPropagator: null,
    sampler: kernelSampler(options.samplerRatio, traceSdk),
    spanProcessors: [processor],
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations,
  });
  sdk.start();

  // Patch the modules already loaded (or bundled) in place; each patch is idempotent.
  const patched: (() => void)[] = [];
  const patch = (
    instrumentation: (typeof instrumentations)[number],
    name: string,
    moduleExports: unknown,
  ) => {
    for (const definition of instrumentation.getModuleDefinitions()) {
      if (definition.name !== name || definition.patch === undefined) continue;
      definition.patch(moduleExports);
      const { unpatch } = definition;
      if (unpatch !== undefined)
        patched.push(() => {
          unpatch(moduleExports);
        });
    }
  };
  patch(pgInstrumentation, 'pg', pg);
  patch(httpInstrumentation, 'http', http);
  patch(httpInstrumentation, 'https', https);

  let stopped: Promise<void> | undefined;
  return {
    enabled: true,
    flush: () => settleWithin(processor.forceFlush(), exportTimeoutMillis),
    shutdown(timeoutMs = SHUTDOWN_TIMEOUT_MS) {
      stopped ??= settleWithin(sdk.shutdown(), timeoutMs).finally(() => {
        for (const unpatch of patched) unpatch();
        for (const instrumentation of instrumentations) instrumentation.disable();
        trace.disable();
        context.disable();
      });
      return stopped;
    },
  };
}
