import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { emptyResource } from '@opentelemetry/resources';
import { describe, expect, it } from 'vitest';
import { redactSpan, redactingExporter } from './span-redaction.js';

const VALUE = 'CANARY_0f4c1c8e-55a2-4a0e-8a8e-3f1d5d3e6b7a';
const CONTEXT = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 };

function span(scope: string, overrides: Partial<ReadableSpan> = {}): ReadableSpan {
  return {
    name: 'pg.query:SELECT pos',
    kind: SpanKind.CLIENT,
    spanContext: () => CONTEXT,
    startTime: [1, 0],
    endTime: [1, 5],
    status: { code: SpanStatusCode.ERROR, message: `invalid input syntax: "${VALUE}"` },
    attributes: {
      'db.system.name': 'postgresql',
      'db.query.text': 'SELECT $1::integer AS n',
      'db.postgresql.values': [VALUE],
      'error.type': '22P02',
    },
    links: [],
    events: [
      {
        name: 'exception',
        time: [1, 4],
        attributes: {
          'exception.type': '22P02',
          'exception.message': `invalid input syntax: "${VALUE}"`,
          'exception.stacktrace': `error: ${VALUE}\n    at x`,
        },
      },
    ],
    duration: [0, 5],
    ended: true,
    resource: emptyResource(),
    instrumentationScope: { name: scope },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
    ...overrides,
  };
}

describe('redactSpan', () => {
  it('keeps allowed attributes and the status code, never messages or values', () => {
    const redacted = redactSpan(
      span('@opentelemetry/instrumentation-pg'),
      new Set(['db.system.name', 'db.query.text', 'error.type']),
    );
    expect(redacted.attributes).toEqual({
      'db.system.name': 'postgresql',
      'db.query.text': 'SELECT $1::integer AS n',
      'error.type': '22P02',
    });
    expect(redacted.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(redacted.events).toEqual([
      { name: 'exception', time: [1, 4], attributes: { 'exception.type': '22P02' } },
    ]);
    expect(redacted.droppedAttributesCount).toBe(1);
    expect(redacted.spanContext()).toBe(CONTEXT);
    expect(JSON.stringify({ ...redacted, resource: undefined })).not.toContain(VALUE);
  });
});

describe('redactingExporter', () => {
  it('exports kernel spans by the kernel allow-list and others by their scope', async () => {
    const inner = new InMemorySpanExporter();
    const exporter = redactingExporter(inner, '@procedureos/kernel', new Set(['pos.command']));
    const http = span('@opentelemetry/instrumentation-http', {
      name: 'GET',
      attributes: {
        'http.method': 'GET',
        'http.status_code': 400,
        'http.url': `https://pos.example/v1/cmd/${VALUE}?token=${VALUE}`,
        'http.target': `/v1/cmd/${VALUE}`,
        'http.user_agent': VALUE,
        'http.client_ip': '203.0.113.9',
      },
    });
    const kernel = span('@procedureos/kernel', {
      name: 'pos.command',
      attributes: { 'pos.command': 'publishProcedure', 'pos.tenant': VALUE },
    });
    const other = span('some-library', { attributes: { anything: VALUE } });
    const result = await new Promise((resolve) => {
      exporter.export([http, kernel, other], resolve);
    });
    await exporter.forceFlush?.();

    const [h, k, o] = inner.getFinishedSpans();
    expect(result).toEqual({ code: 0 });
    expect(h?.attributes).toEqual({ 'http.method': 'GET', 'http.status_code': 400 });
    expect(k?.attributes).toEqual({ 'pos.command': 'publishProcedure' });
    expect(o?.attributes).toEqual({});
    await exporter.shutdown();
  });
});
