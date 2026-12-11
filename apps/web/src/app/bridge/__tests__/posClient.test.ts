import {
  CommandEnvelope,
  QueryEnvelope,
  ULID_PATTERN,
  isCorrelationId,
} from '@procedureos/contracts';
import { describe, expect, it, vi } from 'vitest';
import { PosError } from '../errors.js';
import { createPosClient } from '../posClient.js';
import type { PosClientOptions } from '../posClient.js';
import type { Transport, TransportRequest, TransportResponse } from '../transport.js';

const SERVER_COR = `cor_${'01JSERVER'.padEnd(26, '0')}`;
const ok = (result: unknown): TransportResponse => ({
  status: 200,
  body: { ok: true, result, correlationId: SERVER_COR },
});
const err = (code: string, extra: Record<string, unknown> = {}): TransportResponse => ({
  status: 200,
  body: {
    ok: false,
    error: {
      code,
      message: 'Server text',
      messageKey: 'pos.error.dependencyUnavailable',
      retryable: true,
      correlationId: SERVER_COR,
      ...extra,
    },
  },
});

/** A transport that answers from a script and records every request. */
function scripted(...answers: (TransportResponse | Error | 'hang')[]) {
  const requests: TransportRequest[] = [];
  const transport: Transport = (request) => {
    requests.push(request);
    const next = answers.shift() ?? ok({});
    if (next === 'hang') return new Promise(() => undefined);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { transport, requests };
}

const client = (transport: Transport, extra: Partial<PosClientOptions> = {}) =>
  createPosClient({ transport, guardMode: 'throw', ...extra });

const intentKey = '01JINTENT'.padEnd(26, '0');
const payload = { patch: { orgName: 'Acme' } };

describe('posClient.query', () => {
  it('posts a strict query envelope with a client-proposed correlation ID', async () => {
    const { transport, requests } = scripted(ok({ answer: 42 }));
    const result = await client(transport).query('getMyCapabilities', {
      resources: [],
      includeTenant: true,
    });
    expect(result).toEqual({ ok: true, result: { answer: 42 }, correlationId: SERVER_COR });
    const [request] = requests;
    expect(request?.path).toBe('/v1/query/getMyCapabilities');
    expect(isCorrelationId(request?.headers['x-pos-correlation-id'] ?? '')).toBe(true);
    expect(QueryEnvelope.parse(request?.body)).toEqual({
      query: 'getMyCapabilities',
      schemaVersion: '1',
      params: { resources: [], includeTenant: true },
    });
  });

  it('sends the page request and an explicit correlation ID', async () => {
    const { transport, requests } = scripted(ok([]));
    await client(transport).query('getSystemStatus', {}, { limit: 25 }, { correlationId: 'cor_X' });
    expect(requests[0]?.headers['x-pos-correlation-id']).toBe('cor_X');
    expect(requests[0]?.body).toMatchObject({ page: { limit: 25 } });
  });

  it('accepts JSON string bodies', async () => {
    const { transport } = scripted({
      body: JSON.stringify({ ok: true, result: 1, correlationId: SERVER_COR }),
    });
    await expect(client(transport).query('getSystemStatus', {})).resolves.toMatchObject({
      result: 1,
    });
  });

  it('turns error envelopes into PosErrors with the effective correlation ID', async () => {
    const onError = vi.fn();
    const { transport } = scripted(
      err('RATE_LIMITED', {
        retryAfterSeconds: 3,
        remediation: { kind: 'WAIT', messageKey: 'pos.remediation.wait' },
        fieldErrors: [{ path: 'params.x', code: 'REQUIRED', message: 'Required' }],
      }),
    );
    const error = await client(transport, { onError })
      .query('getSystemStatus', {})
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PosError);
    expect(error).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
      correlationId: SERVER_COR,
      retryAfterMs: 3000,
      messageKey: 'pos.error.dependencyUnavailable',
      remediation: { kind: 'WAIT', messageKey: 'pos.remediation.wait' },
      fieldErrors: [{ path: 'params.x', code: 'REQUIRED', message: 'Required' }],
      httpStatus: 200,
    });
    expect(onError).toHaveBeenCalledWith(error, { kind: 'query', name: 'getSystemStatus' });
  });

  it.each([
    ['an HTML page', { status: 502, body: '<html>Bad gateway</html>' }],
    ['a body without ok', { status: 200, body: { result: 1 } }],
    ['an unknown error code', err('SOMETHING_NEW')],
    ['an incomplete success', { status: 200, body: { ok: true } }],
  ])('rejects %s as BAD_RESPONSE with the proposed correlation ID', async (_label, response) => {
    const { transport, requests } = scripted(response);
    const error = await client(transport)
      .query('getSystemStatus', {})
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'BAD_RESPONSE', retryable: true });
    expect((error as PosError).correlationId).toBe(requests[0]?.headers['x-pos-correlation-id']);
  });

  it('reports a transport failure without response as NETWORK', async () => {
    const { transport } = scripted(new Error('offline'));
    await expect(client(transport).query('getSystemStatus', {})).rejects.toMatchObject({
      code: 'NETWORK',
      retryable: true,
    });
  });

  it('times out after the query timeout (S17-DR-009)', async () => {
    const { transport } = scripted('hang');
    await expect(
      client(transport, { timeoutsMs: { query: 10 } }).query('getSystemStatus', {}),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('stops waiting when the caller aborts', async () => {
    const { transport } = scripted('hang');
    const controller = new AbortController();
    const pending = client(transport).query('getSystemStatus', {}, undefined, {
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('validates results with the owner schema hook in development and test builds', async () => {
    const validateResult = vi.fn(() => {
      throw new Error('schema drift');
    });
    const { transport } = scripted(ok({ bad: true }));
    await expect(
      client(transport, { validateResult }).query('getSystemStatus', {}),
    ).rejects.toThrow('schema drift');
    expect(validateResult).toHaveBeenCalledWith('getSystemStatus', { bad: true });
  });

  it('throws on identity fields before sending in test builds', async () => {
    const { transport, requests } = scripted();
    const params = { resources: [], tenantId: 'tnt_x' } as unknown as { resources: [] };
    await expect(client(transport).query('getMyCapabilities', params)).rejects.toMatchObject({
      code: 'CLIENT_VALIDATION',
    });
    expect(requests).toHaveLength(0);
  });
});

describe('posClient.command (S17-AC-003)', () => {
  it('sends a command envelope with a ULID commandId and the intent key', async () => {
    const { transport, requests } = scripted(ok({ settings: {} }));
    const tenant = `tnt_${'01JTENANT'.padEnd(26, '0')}` as const;
    const expected = [{ aggregate: 'tenant_settings', id: tenant, revision: 3 }];
    await client(transport).command('updateTenantSettings', payload, { intentKey, expected });
    const envelope = CommandEnvelope.parse(requests[0]?.body);
    expect(requests[0]?.path).toBe('/v1/cmd/updateTenantSettings');
    expect(envelope).toMatchObject({
      command: 'updateTenantSettings',
      schemaVersion: '1',
      idempotencyKey: intentKey,
      expected,
      payload,
    });
    expect(envelope.commandId).toMatch(ULID_PATTERN);
    expect(JSON.stringify(envelope)).not.toMatch(/tenantId|accountId|principal|cloudId/);
  });

  it('retries once on a transport failure with the same key and a fresh commandId', async () => {
    const { transport, requests } = scripted(new Error('offline'), ok({}));
    await client(transport).command('updateTenantSettings', payload, { intentKey });
    expect(requests).toHaveLength(2);
    const [first, second] = requests.map((r) => CommandEnvelope.parse(r.body));
    expect(first?.idempotencyKey).toBe(intentKey);
    expect(second?.idempotencyKey).toBe(intentKey);
    expect(first?.commandId).not.toBe(second?.commandId);
    expect(requests[0]?.headers['x-pos-correlation-id']).toBe(
      requests[1]?.headers['x-pos-correlation-id'],
    );
  });

  it('gives up after one retry', async () => {
    const { transport, requests } = scripted(new Error('a'), new Error('b'), ok({}));
    await expect(
      client(transport).command('updateTenantSettings', payload, { intentKey }),
    ).rejects.toMatchObject({ code: 'NETWORK' });
    expect(requests).toHaveLength(2);
  });

  it('never retries a server answer or a timeout', async () => {
    const answered = scripted(err('DEPENDENCY_UNAVAILABLE'), ok({}));
    await expect(
      client(answered.transport).command('updateTenantSettings', payload, { intentKey }),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(answered.requests).toHaveLength(1);

    const hanging = scripted('hang', ok({}));
    await expect(
      client(hanging.transport, { timeoutsMs: { command: 10 } }).command(
        'updateTenantSettings',
        payload,
        { intentKey },
      ),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(hanging.requests).toHaveLength(1);
  });

  it('throws on tenantId in test builds and strips it in production', async () => {
    const tainted = { ...payload, tenantId: 'tnt_x' } as typeof payload;
    const blocked = scripted();
    await expect(
      client(blocked.transport).command('updateTenantSettings', tainted, { intentKey }),
    ).rejects.toMatchObject({ code: 'CLIENT_VALIDATION' });
    expect(blocked.requests).toHaveLength(0);

    const prod = scripted(ok({}));
    await client(prod.transport, { guardMode: 'strip' }).command('updateTenantSettings', tainted, {
      intentKey,
    });
    expect(CommandEnvelope.parse(prod.requests[0]?.body).payload).toEqual(payload);
  });

  it('rejects an intent key that is not a valid idempotency key', async () => {
    const { transport, requests } = scripted();
    await expect(
      client(transport).command('updateTenantSettings', payload, { intentKey: 'short' }),
    ).rejects.toMatchObject({ code: 'CLIENT_VALIDATION' });
    expect(requests).toHaveLength(0);
  });
});
