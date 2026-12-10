import { describe, expect, it, vi } from 'vitest';

// @forge/bridge throws on import outside a Custom UI iframe; the unit tests replace it.
const invokeRemote = vi.hoisted(() => vi.fn());
vi.mock('@forge/bridge', () => ({ invokeRemote }));

const { fetchSystemStatus, parseEnvelope, shortSha } = await import('./system-status.js');

describe('fetchSystemStatus', () => {
  it('posts the query envelope with no identity fields and parses the response', async () => {
    invokeRemote.mockResolvedValueOnce({
      status: 200,
      body: { ok: true, correlationId: 'cor_X', result: {} },
    });
    await expect(fetchSystemStatus()).resolves.toMatchObject({ ok: true });
    expect(invokeRemote).toHaveBeenCalledWith({
      path: '/v1/query/getSystemStatus',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { query: 'getSystemStatus', schemaVersion: '1', params: {} },
    });
  });
});

describe('parseEnvelope', () => {
  const okBody = { ok: true, correlationId: 'cor_X', result: { environment: 'development' } };

  it('accepts bridge responses with object or string bodies', () => {
    expect(parseEnvelope({ body: okBody, status: 200 })).toMatchObject({ ok: true });
    expect(parseEnvelope({ body: JSON.stringify(okBody), status: 200 })).toMatchObject({
      ok: true,
    });
  });

  it('accepts error envelopes regardless of HTTP status (OQ-08)', () => {
    const errBody = { ok: false, error: { code: 'UNAUTHENTICATED', correlationId: 'cor_Y' } };
    expect(parseEnvelope({ body: errBody, status: 200 })).toMatchObject({ ok: false });
  });

  it('rejects non-envelope responses', () => {
    expect(() => parseEnvelope({ body: '<html>' })).toThrow();
  });

  it('shortens SHAs', () => {
    expect(shortSha('abc1234def'.padEnd(40, '0'))).toBe('abc1234');
  });
});
