import { request } from 'node:http';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installBodyGuard } from './body-guard.js';
import { mapError } from './error-mapper.js';
import { installResponseHeaders } from './headers.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ bodyLimit: 2 * 1024 * 1024 });
  installResponseHeaders(app);
  installBodyGuard(app, {
    limitFor: (request) => (request.url.startsWith('/big') ? 2 * 1024 * 1024 : 1024),
  });
  app.setErrorHandler(async (error, _request, reply) => {
    const { response } = mapError(error, 'cor_test');
    return reply.code(response.status).headers(response.headers).send(response.body);
  });
  app.post('/echo', (request, reply) => reply.send({ ok: true, body: request.body }));
  app.post('/big', (_request, reply) => reply.send({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const post = (payload: string, headers: Record<string, string> = {}, url = '/echo') =>
  app.inject({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json', ...headers },
    payload,
  });

const fieldErrorsOf = (res: Awaited<ReturnType<typeof post>>) =>
  res.json<{ error: { code: string; fieldErrors: { path: string; code: string }[] } }>().error;

describe('body guard (S02-DR-141, http)', () => {
  it('passes valid JSON through', async () => {
    const res = await post('{"a":[1,2]}');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, body: { a: [1, 2] } });
  });

  it('rejects an oversized body by content-length before reading it', async () => {
    const res = await post(JSON.stringify({ pad: 'x'.repeat(2_000) }));
    expect(res.statusCode).toBe(400);
    expect(fieldErrorsOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [{ path: '', code: 'PAYLOAD_TOO_LARGE' }],
    });
  });

  it('stops a chunked body without content-length once it passes the limit', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(`${address}/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      });
      req.on('response', (incoming) => {
        let body = '';
        incoming.on('data', (chunk: Buffer) => (body += chunk.toString()));
        incoming.on('end', () => {
          resolve({ status: incoming.statusCode ?? 0, body });
        });
      });
      req.on('error', reject);
      req.write('{"pad":"');
      for (let i = 0; i < 20; i += 1) req.write('x'.repeat(100));
      req.end('"}');
    });
    expect(res.status).toBe(400);
    expect(res.body).toContain('PAYLOAD_TOO_LARGE');
  });

  it('honours a larger per-route limit up to the ceiling', async () => {
    const res = await post(JSON.stringify({ pad: 'x'.repeat(60_000) }), {}, '/big');
    expect(res.statusCode).toBe(200);
  });

  it('rejects depth 33, oversized arrays and prototype keys with specific codes (S02-AC-043)', async () => {
    const deep = '{"a":'.repeat(33) + '1' + '}'.repeat(33);
    expect(fieldErrorsOf(await post(deep)).fieldErrors[0]?.code).toBe('PAYLOAD_TOO_LARGE');
    const proto = await post('{"payload":{"__proto__":{"admin":true}}}');
    expect(fieldErrorsOf(proto).fieldErrors).toEqual([
      expect.objectContaining({ path: 'payload.__proto__', code: 'PROTOTYPE_POLLUTION' }),
    ]);
    const ctor = await post('{"constructor":{"prototype":{}}}');
    expect(fieldErrorsOf(ctor).fieldErrors[0]?.code).toBe('PROTOTYPE_POLLUTION');
    const arr = await app.inject({
      method: 'POST',
      url: '/big',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ items: new Array(1_001).fill(0) }),
    });
    expect(fieldErrorsOf(arr).fieldErrors).toEqual([
      expect.objectContaining({ path: 'items', code: 'TOO_BIG' }),
    ]);
  });

  it('accepts JSON only', async () => {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const res = await post('a=1', { 'content-type': contentType });
      expect(res.statusCode).toBe(400);
      expect(fieldErrorsOf(res).fieldErrors[0]?.code).toBe('INVALID_FORMAT');
    }
    const charset = await post('{"a":1}', { 'content-type': 'application/json; charset=utf-8' });
    expect(charset.statusCode).toBe(200);
  });

  it('rejects malformed and empty JSON without echoing it', async () => {
    const res = await post('{"secret": "canary-value-1234"');
    expect(res.statusCode).toBe(400);
    expect(fieldErrorsOf(res).fieldErrors[0]?.code).toBe('INVALID_FORMAT');
    expect(res.body).not.toContain('canary-value-1234');
    expect((await post('')).statusCode).toBe(400);
  });

  it('sets the security headers on every response', async () => {
    const res = await post('{}');
    expect(res.headers).toMatchObject({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
  });
});
