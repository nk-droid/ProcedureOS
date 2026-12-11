/**
 * Streamed response size cap (S15-DR-025): 5 MiB for Confluence page bodies, 2 MiB for anything
 * else. Bytes are counted as they arrive and the stream is cancelled as soon as the cap is passed.
 */

const MIB = 1024 * 1024;

export const SIZE_CAPS = Object.freeze({
  DEFAULT: 2 * MIB,
  CONFLUENCE_PAGE_BODY: 5 * MIB,
});

/** No request may raise its cap above this. */
export const MAX_SIZE_CAP = SIZE_CAPS.CONFLUENCE_PAGE_BODY;

export type CappedRead =
  | { readonly kind: 'OK'; readonly bytes: Uint8Array }
  /** The cap was passed; the stream was cancelled after `receivedBytes`. */
  | { readonly kind: 'TOO_LARGE'; readonly receivedBytes: number }
  /** `signal` aborted (deadline or per-call timeout) before the body was complete. */
  | { readonly kind: 'ABORTED' }
  /** The stream failed mid-body (e.g. connection reset). */
  | { readonly kind: 'STREAM_ERROR' };

/** True when a `Content-Length` header already announces more than `capBytes`. */
export function declaresTooLarge(contentLength: string | null, capBytes: number): boolean {
  if (contentLength === null || !/^\d{1,16}$/.test(contentLength.trim())) return false;
  return Number(contentLength.trim()) > capBytes;
}

/** Discards a body without reading it. */
export async function discard(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (body === null) return;
  try {
    await body.cancel();
  } catch {
    // Already closed or errored: nothing left to release.
  }
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Reads `body` fully unless it passes `capBytes` or `signal` aborts; never throws. */
export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  capBytes: number,
  signal: AbortSignal,
): Promise<CappedRead> {
  if (body === null) return { kind: 'OK', bytes: new Uint8Array(0) };
  if (signal.aborted) {
    await discard(body);
    return { kind: 'ABORTED' };
  }
  // Read through a function: the abort can happen while a read is pending.
  const aborted = (): boolean => signal.aborted;
  const reader = body.getReader();
  const onAbort = (): void => {
    reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (aborted()) return { kind: 'ABORTED' };
      if (next.done) return { kind: 'OK', bytes: concat(chunks, total) };
      total += next.value.byteLength;
      if (total > capBytes) {
        await reader.cancel().catch(() => undefined);
        return { kind: 'TOO_LARGE', receivedBytes: total };
      }
      chunks.push(next.value);
    }
  } catch {
    return aborted() ? { kind: 'ABORTED' } : { kind: 'STREAM_ERROR' };
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}
