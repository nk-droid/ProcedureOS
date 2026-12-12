import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { DestinationStream } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';
import {
  KERNEL_SPANS,
  MAX_SPAN_ATTRIBUTE_LENGTH,
  SPAN_ATTRIBUTE_NAMES,
  currentTraceparent,
  inSpan,
  spanAttributes,
  startTracing,
  traceparentLink,
  tracesUrl,
} from './tracing.js';
import type { SpanAttributes, Tracing } from './tracing.js';

const BASE = { serviceName: 'pos-test', role: 'test', version: '0.0.0', environment: 'local' };
const PARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

let tracing: Tracing | undefined;

afterEach(async () => {
  await tracing?.shutdown();
  tracing = undefined;
});

async function traced(samplerRatio = 1) {
  const exporter = new InMemorySpanExporter();
  tracing = await startTracing({ ...BASE, samplerRatio, exporter, exportDelayMs: 10 });
  return exporter;
}

describe('span attributes', () => {
  it('keeps allow-listed attributes only, never a tenant', () => {
    const attributes = {
      'pos.command': 'setFeatureFlag',
      'pos.correlation_id': 'cor_01J0000000000000000000000',
      tenantId: 'tnt_01J0000000000000000000000',
      'pos.tenant_id': 'tnt_01J0000000000000000000000',
      'pos.result': undefined,
    } as SpanAttributes;
    expect(spanAttributes(attributes)).toEqual({
      'pos.command': 'setFeatureFlag',
      'pos.correlation_id': 'cor_01J0000000000000000000000',
    });
    expect(SPAN_ATTRIBUTE_NAMES.some((name) => /tenant|account|user/i.test(name))).toBe(false);
  });

  it('cuts long string values', () => {
    const long = 'x'.repeat(MAX_SPAN_ATTRIBUTE_LENGTH + 50);
    expect(spanAttributes({ 'pos.code': long })['pos.code']).toHaveLength(
      MAX_SPAN_ATTRIBUTE_LENGTH,
    );
  });
});

describe('traceparent', () => {
  it('links to a well-formed traceparent and refuses others', () => {
    expect(traceparentLink(PARENT)?.context).toEqual({
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      traceFlags: 1,
      isRemote: true,
    });
    for (const bad of [
      '',
      '01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      '00-00000000000000000000000000000000-b7ad6b7169203331-01',
      '00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01',
      '00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01',
      `${PARENT}-extra`,
    ]) {
      expect(traceparentLink(bad)).toBeUndefined();
    }
  });

  it('is absent without tracing', async () => {
    expect(currentTraceparent()).toBeUndefined();
    await inSpan('pos.command', {}, () => {
      expect(currentTraceparent()).toBeUndefined();
      return Promise.resolve();
    });
  });

  it('points at the active sampled span', async () => {
    await traced();
    await inSpan('pos.command', {}, () => {
      const span = trace.getActiveSpan()?.spanContext();
      expect(currentTraceparent()).toBe(`00-${span?.traceId ?? ''}-${span?.spanId ?? ''}-01`);
      return Promise.resolve();
    });
  });
});

describe('inSpan', () => {
  it('runs the work and rethrows its failure without tracing', async () => {
    await expect(inSpan('pos.query', {}, () => Promise.resolve(7))).resolves.toBe(7);
    await expect(
      inSpan('pos.query', {}, () => Promise.reject(new RangeError('boom'))),
    ).rejects.toThrow('boom');
  });

  it('records allow-listed attributes and the error class, not the message', async () => {
    const exporter = await traced();
    await expect(
      inSpan('pos.command', { attributes: { 'pos.command': 'doIt' } }, (span) => {
        span.set({ 'pos.correlation_id': 'cor_x', ...({ tenantId: 'tnt_x' } as SpanAttributes) });
        return Promise.reject(new RangeError('secret detail'));
      }),
    ).rejects.toThrow(RangeError);
    await tracing?.flush();
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('pos.command');
    expect(span?.attributes).toEqual({
      'pos.command': 'doIt',
      'pos.correlation_id': 'cor_x',
      'error.type': 'RangeError',
    });
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(span?.events).toEqual([]);
  });

  it('starts a linked root span for a producer traceparent, sampled because it is', async () => {
    const exporter = await traced(0.000_001);
    await inSpan('pos.job', { linkTo: PARENT, attributes: { 'pos.task': 't' } }, () =>
      inSpan('pos.event.deliver', {}, () => Promise.resolve()),
    );
    await tracing?.flush();
    const spans = exporter.getFinishedSpans();
    const job = spans.find((span) => span.name === 'pos.job');
    const delivery = spans.find((span) => span.name === 'pos.event.deliver');
    expect(job?.links.map((link) => link.context.spanId)).toEqual(['b7ad6b7169203331']);
    expect(job?.spanContext().traceId).not.toBe('0af7651916cd43dd8448eb211c80319c');
    expect(job?.parentSpanContext).toBeUndefined();
    expect(delivery?.parentSpanContext?.spanId).toBe(job?.spanContext().spanId);
  });

  it('nests a kernel span under the active one', async () => {
    const exporter = await traced();
    await inSpan('pos.outbox.publish', {}, () =>
      inSpan('pos.command', {}, () => Promise.resolve()),
    );
    await tracing?.flush();
    const [inner, outer] = exporter.getFinishedSpans();
    expect(inner?.parentSpanContext?.spanId).toBe(outer?.spanContext().spanId);
  });

  it('names every kernel span', () => {
    expect(KERNEL_SPANS).toEqual([
      'pos.command',
      'pos.query',
      'pos.job',
      'pos.outbox.publish',
      'pos.event.deliver',
    ]);
  });
});

describe('log lines', () => {
  const capture = () => {
    const raw: string[] = [];
    const destination: DestinationStream = { write: (chunk: string) => raw.push(chunk) };
    const logger = createLogger({ level: 'info', service: 'pos-test' }, destination);
    const lines = () => raw.map((chunk) => JSON.parse(chunk) as Record<string, unknown>);
    return { logger, lines };
  };

  it('name the active sampled span', async () => {
    await traced();
    const { logger, lines } = capture();
    let ids: { traceId: string; spanId: string } | undefined;
    await inSpan('pos.command', {}, () => {
      const span = trace.getActiveSpan()?.spanContext();
      ids = { traceId: span?.traceId ?? '', spanId: span?.spanId ?? '' };
      logger.info('command.succeeded');
      return Promise.resolve();
    });
    logger.info('command.succeeded');
    const [inside, outside] = lines();
    expect(inside).toMatchObject(ids ?? {});
    expect(outside).not.toHaveProperty('traceId');
    expect(outside).not.toHaveProperty('spanId');
  });

  it('carry no trace fields without tracing', async () => {
    const { logger, lines } = capture();
    await inSpan('pos.command', {}, () => {
      logger.info('command.succeeded');
      return Promise.resolve();
    });
    expect(lines()[0]).not.toHaveProperty('traceId');
  });
});

describe('startTracing', () => {
  it('stays off without an endpoint or exporter', async () => {
    tracing = await startTracing({ ...BASE, samplerRatio: 1 });
    expect(tracing.enabled).toBe(false);
    await inSpan('pos.command', {}, () => {
      expect(trace.getActiveSpan()?.isRecording() ?? false).toBe(false);
      return Promise.resolve();
    });
  });

  it('records nothing and stores no traceparent at ratio 0, even for a sampled producer', async () => {
    const exporter = await traced(0);
    await inSpan('pos.command', {}, () => {
      expect(currentTraceparent()).toBeUndefined();
      return Promise.resolve();
    });
    await inSpan('pos.job', { linkTo: PARENT }, () => Promise.resolve());
    await tracing?.flush();
    expect(exporter.getFinishedSpans()).toEqual([]);
  });

  it('derives the OTLP traces URL from the base endpoint', () => {
    expect(tracesUrl('http://localhost:4318')).toBe('http://localhost:4318/v1/traces');
    expect(tracesUrl('https://otel.example/base/')).toBe('https://otel.example/base/v1/traces');
  });

  it('never blocks the work when the collector is unreachable', async () => {
    // A port that refuses connections: listen, note the port, close.
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) =>
      server.close(() => {
        resolve();
      }),
    );
    tracing = await startTracing({
      ...BASE,
      samplerRatio: 1,
      endpoint: `http://127.0.0.1:${String(port)}`,
      exportTimeoutMs: 200,
      exportDelayMs: 10,
    });
    expect(tracing.enabled).toBe(true);
    const started = performance.now();
    for (let i = 0; i < 50; i += 1) await inSpan('pos.command', {}, () => Promise.resolve(i));
    expect(performance.now() - started).toBeLessThan(500);
    const flushed = performance.now();
    await tracing.flush();
    await tracing.shutdown(300);
    expect(performance.now() - flushed).toBeLessThan(1_500);
  });
});
