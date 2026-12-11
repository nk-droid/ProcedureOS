import { describe, expect, it } from 'vitest';
import { flush } from '../testing/manual-time.js';
import { textStream } from '../testing/responses.js';
import { failingStream, meteredStream, stalledStream } from '../../test/support/streams.js';
import { SIZE_CAPS, declaresTooLarge, readCapped } from './size-guard.js';

const MIB = 1024 * 1024;
const open = (): AbortSignal => new AbortController().signal;

describe('readCapped (S15-DR-025)', () => {
  it('caps Confluence page bodies at 5 MiB and everything else at 2 MiB', () => {
    expect(SIZE_CAPS).toEqual({ DEFAULT: 2 * MIB, CONFLUENCE_PAGE_BODY: 5 * MIB });
  });

  it('aborts a 6 MiB page body at 5 MiB (S15-AC-009)', async () => {
    const chunk = 64 * 1024;
    const { stream, stats } = meteredStream(6 * MIB, chunk);
    const result = await readCapped(stream, SIZE_CAPS.CONFLUENCE_PAGE_BODY, open());
    expect(result).toEqual({ kind: 'TOO_LARGE', receivedBytes: 5 * MIB + chunk });
    expect(stats.cancelled).toBe(true);
    expect(stats.pulledBytes).toBeLessThanOrEqual(5 * MIB + chunk);
  });

  it('returns a body up to exactly the cap', async () => {
    const { stream, stats } = meteredStream(2 * MIB);
    const result = await readCapped(stream, SIZE_CAPS.DEFAULT, open());
    expect(result.kind).toBe('OK');
    expect(result.kind === 'OK' ? result.bytes.byteLength : -1).toBe(2 * MIB);
    expect(stats.cancelled).toBe(false);
  });

  it('returns the bytes of a small body', async () => {
    const result = await readCapped(textStream('{"id":"10001"}'), SIZE_CAPS.DEFAULT, open());
    expect(result.kind === 'OK' ? new TextDecoder().decode(result.bytes) : null).toBe(
      '{"id":"10001"}',
    );
  });

  it('treats a missing body as empty', async () => {
    await expect(readCapped(null, 10, open())).resolves.toEqual({
      kind: 'OK',
      bytes: new Uint8Array(0),
    });
  });

  it('cancels a stalled body when the signal aborts', async () => {
    const controller = new AbortController();
    const { stream, stats } = stalledStream();
    const reading = readCapped(stream, SIZE_CAPS.DEFAULT, controller.signal);
    await flush();
    controller.abort();
    await expect(reading).resolves.toEqual({ kind: 'ABORTED' });
    expect(stats.cancelled).toBe(true);
  });

  it('does not start reading after the signal aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { stream, stats } = meteredStream(100);
    await expect(readCapped(stream, 1_000, controller.signal)).resolves.toEqual({
      kind: 'ABORTED',
    });
    expect(stats.pulledBytes).toBe(0);
    expect(stats.cancelled).toBe(true);
  });

  it('reports a stream that fails mid-body', async () => {
    await expect(readCapped(failingStream('{"par'), 1_000, open())).resolves.toEqual({
      kind: 'STREAM_ERROR',
    });
  });
});

describe('declaresTooLarge', () => {
  it.each([
    ['5242881', 5 * MIB, true],
    ['5242880', 5 * MIB, false],
    [null, 10, false],
    ['abc', 10, false],
    ['-5', 10, false],
  ])('Content-Length %j against %d → %s', (header, cap, expected) => {
    expect(declaresTooLarge(header, cap)).toBe(expected);
  });
});
