import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { startTracing } from '../telemetry/tracing.js';

/** One exported span as plain data: what a collector would receive. */
export type CapturedSpan = {
  readonly name: string;
  readonly scope: string;
  readonly attributes: unknown;
  readonly status: unknown;
  readonly events: unknown;
  readonly links: unknown;
};

const captured = (span: ReadableSpan): CapturedSpan => ({
  name: span.name,
  scope: span.instrumentationScope.name,
  attributes: span.attributes,
  status: span.status,
  events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
  links: span.links.map((link) => ({ attributes: link.attributes })),
});

export type TestTracing = {
  /** Every span exported so far, after a flush; those after the first `from`. */
  spans(from?: number): Promise<CapturedSpan[]>;
  shutdown(): Promise<void>;
};

/**
 * Production tracing ({@link startTracing}: kernel, `pg` and `http` spans, export redaction) for a
 * test process, every span sampled and exported to memory. Patches `pg`, `http` and `https` for
 * the process until `shutdown`.
 */
export async function startTestTracing(serviceName: string): Promise<TestTracing> {
  const exporter = new InMemorySpanExporter();
  const tracing = await startTracing({
    serviceName,
    role: 'test',
    version: '0.0.0',
    environment: 'local',
    samplerRatio: 1,
    exporter,
    exportDelayMs: 10,
  });
  return {
    async spans(from = 0) {
      await tracing.flush();
      return exporter.getFinishedSpans().slice(from).map(captured);
    },
    shutdown: () => tracing.shutdown(),
  };
}
