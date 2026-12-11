/** A byte stream of `totalBytes` in `chunkBytes` pieces that records how much was pulled. */
export function meteredStream(totalBytes: number, chunkBytes = 64 * 1024) {
  const stats = { pulledBytes: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const remaining = totalBytes - stats.pulledBytes;
        if (remaining <= 0) {
          controller.close();
          return;
        }
        const size = Math.min(chunkBytes, remaining);
        stats.pulledBytes += size;
        controller.enqueue(new Uint8Array(size).fill(0x61));
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, stats };
}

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

/** A stream that delivers `first` and then fails, like a reset connection. */
export function failingStream(first: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) {
        controller.error(new Error('ECONNRESET'));
        return;
      }
      sent = true;
      controller.enqueue(new TextEncoder().encode(first));
    },
  });
}

/** A stream that never delivers anything until cancelled. */
export function stalledStream() {
  const stats = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise<void>(() => undefined);
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  return { stream, stats };
}
