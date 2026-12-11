import type { TransportResponse } from '../transport/transport.js';

/** A stream of the given text in one chunk. */
export function textStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** A transport response; header names are matched case-insensitively, as `fetch` does. */
export function response(
  status: number,
  body: string | ReadableStream<Uint8Array> | null = null,
  headers: Readonly<Record<string, string>> = {},
): TransportResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (name) => lower.get(name.toLowerCase()) ?? null },
    body: typeof body === 'string' ? textStream(body) : body,
  };
}
