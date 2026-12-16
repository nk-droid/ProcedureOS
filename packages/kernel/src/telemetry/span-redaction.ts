import type { Attributes } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter, TimedEvent } from '@opentelemetry/sdk-trace';

/**
 * The attribute allow-list of every exported span (S02-DR-121, S02-DR-123), by instrumentation
 * scope. Kernel spans keep their own allow-list; instrumentation spans keep only attributes no
 * request, row or error value can reach: statement text (statements are parameterised and `pg`
 * records no values), operation, status, route template, peer address. URLs and query strings,
 * targets, user agents, client addresses, `Host` and connection strings are dropped. A scope not
 * listed keeps no attribute.
 */
export const EXPORTED_SPAN_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  '@opentelemetry/instrumentation-pg': new Set([
    'db.system',
    'db.system.name',
    'db.name',
    'db.namespace',
    'db.statement',
    'db.query.text',
    'db.operation.name',
    'db.user',
    'net.peer.name',
    'net.peer.port',
    'server.address',
    'server.port',
    'error.type',
  ]),
  '@opentelemetry/instrumentation-http': new Set([
    'http.method',
    'http.request.method',
    'http.status_code',
    'http.response.status_code',
    'http.route',
    'http.flavor',
    'network.protocol.version',
    'error.type',
  ]),
  '@opentelemetry/instrumentation-undici': new Set([
    'http.request.method',
    'http.response.status_code',
    'server.address',
    'server.port',
    'url.scheme',
    'network.protocol.version',
    'error.type',
  ]),
};

/** What an exception event keeps: the error's class, never its message or stack. */
const EXCEPTION_ATTRIBUTES: ReadonlySet<string> = new Set(['exception.type']);

function pick(attributes: Attributes | undefined, allowed: ReadonlySet<string>): Attributes {
  if (attributes === undefined) return {};
  return Object.fromEntries(Object.entries(attributes).filter(([key]) => allowed.has(key)));
}

/**
 * `span` as it may leave the process: its attributes and its events' attributes cut to
 * `allowed` (exception events to `exception.type`), and its status without a message. `pg`
 * failures set the driver's error message as the status message, and Postgres quotes the
 * offending value in it (`invalid input syntax for type integer: "<value>"`).
 */
export function redactSpan(span: ReadableSpan, allowed: ReadonlySet<string>): ReadableSpan {
  const attributes = pick(span.attributes, allowed);
  const removed = Object.keys(span.attributes).length - Object.keys(attributes).length;
  const events = span.events.map((event): TimedEvent => ({
    ...event,
    attributes: pick(event.attributes, event.name === 'exception' ? EXCEPTION_ATTRIBUTES : allowed),
  }));
  return {
    name: span.name,
    kind: span.kind,
    spanContext: () => span.spanContext(),
    ...(span.parentSpanContext === undefined ? {} : { parentSpanContext: span.parentSpanContext }),
    startTime: span.startTime,
    endTime: span.endTime,
    status: { code: span.status.code },
    attributes,
    links: span.links,
    events,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount + removed,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

/**
 * Wraps `exporter` so every span goes out through {@link redactSpan}: kernel spans with
 * `kernelAttributes`, instrumentation spans with their scope's {@link EXPORTED_SPAN_ATTRIBUTES}.
 */
export function redactingExporter(
  exporter: SpanExporter,
  kernelScope: string,
  kernelAttributes: ReadonlySet<string>,
): SpanExporter {
  const NONE: ReadonlySet<string> = new Set();
  const allowedFor = (scope: string) =>
    scope === kernelScope ? kernelAttributes : (EXPORTED_SPAN_ATTRIBUTES[scope] ?? NONE);
  return {
    export(spans, resultCallback) {
      exporter.export(
        spans.map((span) => redactSpan(span, allowedFor(span.instrumentationScope.name))),
        resultCallback,
      );
    },
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
  };
}
