import { describe, expect, it } from 'vitest';
import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { createGatewayCore } from '../http/request.js';
import type { UpstreamRequest } from '../http/request.js';
import type { TransportRequest, TransportSendOptions } from '../transport/transport.js';
import { TransportError, TransportRefusal } from '../transport/transport.js';
import { PRINCIPALS, TENANT, contextFor } from './context.js';
import { FakeAtlassianTransport } from './fake-transport.js';
import type { FakeFault, RecordedExchange } from './fake-transport.js';
import { ManualTime } from './manual-time.js';
import { SYNTHETIC_EXCHANGES } from './recorded-fixtures.js';

const USER = contextFor(PRINCIPALS.USER);
const options = (signal = new AbortController().signal): TransportSendOptions => ({
  as: 'USER',
  ctx: USER,
  signal,
});

const get = (path: string, query?: Readonly<Record<string, string>>): TransportRequest => ({
  product: 'CONFLUENCE',
  method: 'GET',
  path,
  ...(query === undefined ? {} : { query }),
});

async function bodyOf(fake: FakeAtlassianTransport, request: TransportRequest): Promise<unknown> {
  const res = await fake.send(request, options());
  return res.body === null ? null : (JSON.parse(await new Response(res.body).text()) as unknown);
}

const exchange = (
  name: string,
  request: Partial<RecordedExchange['request']>,
  body: unknown,
): RecordedExchange => ({
  name,
  request: { product: 'JIRA', method: 'POST', path: '/rest/api/3/search/jql', ...request },
  response: { status: 200, body },
});

describe('FakeAtlassianTransport replay', () => {
  it('answers with the most specific matching recording', async () => {
    const fake = new FakeAtlassianTransport([
      exchange('generic', {}, { page: 1 }),
      exchange('by token', { body: { nextPageToken: 't2' } }, { page: 2 }),
      exchange('by token and jql', { body: { nextPageToken: 't2', jql: 'x' } }, { page: 3 }),
    ]);
    const search = (body: TransportRequest['body']): TransportRequest => ({
      product: 'JIRA',
      method: 'POST',
      path: '/rest/api/3/search/jql',
      ...(body === undefined ? {} : { body }),
    });
    expect(await bodyOf(fake, search({ jql: 'x', maxResults: 5 }))).toEqual({ page: 1 });
    expect(await bodyOf(fake, search({ jql: 'y', nextPageToken: 't2' }))).toEqual({ page: 2 });
    expect(await bodyOf(fake, search({ nextPageToken: 't2', jql: 'x' }))).toEqual({ page: 3 });
    expect(fake.calls.map((c) => c.exchange)).toEqual(['generic', 'by token', 'by token and jql']);
  });

  it('compares body fields as JSON regardless of key order', async () => {
    const fake = new FakeAtlassianTransport([
      exchange('nested', { body: { filter: { a: 1, b: [1, { c: 2, d: 3 }] } } }, { ok: true }),
    ]);
    const body = { filter: { b: [1, { d: 3, c: 2 }], a: 1 } };
    expect(
      await bodyOf(fake, { product: 'JIRA', method: 'POST', path: '/rest/api/3/search/jql', body }),
    ).toEqual({
      ok: true,
    });
  });

  it('matches query parameters exactly and prefers the recording that names more of them', async () => {
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES);
    const page = '/wiki/api/v2/pages/163842';
    const plain = (await bodyOf(fake, get(page))) as { body: unknown };
    const adf = (await bodyOf(fake, get(page, { 'body-format': 'atlas_doc_format' }))) as {
      body: { atlas_doc_format?: unknown };
    };
    expect(plain.body).toEqual({});
    expect(adf.body.atlas_doc_format).toBeDefined();
  });

  it('answers 404 to anything unrecorded and lists it as unmatched', async () => {
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES);
    const res = await fake.send(get('/wiki/api/v2/pages/42'), options());
    expect(res.status).toBe(404);
    expect(fake.unmatched.map((c) => c.request.path)).toEqual(['/wiki/api/v2/pages/42']);
    expect(fake.calls[0]).toMatchObject({ as: 'USER', tenantId: TENANT, cloudId: 'cloud-1' });
  });

  it('lets a later recording override an earlier one', async () => {
    const fake = new FakeAtlassianTransport([exchange('old', {}, { v: 1 })]);
    fake.record(exchange('new', {}, { v: 2 }));
    expect(
      await bodyOf(fake, { product: 'JIRA', method: 'POST', path: '/rest/api/3/search/jql' }),
    ).toEqual({
      v: 2,
    });
  });

  it('refuses a path no template produces, like the real transport', async () => {
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES);
    await expect(
      fake.send(get('/wiki/api/v2/pages/%2e%2e/admin'), options()),
    ).rejects.toBeInstanceOf(TransportRefusal);
    expect(fake.calls).toEqual([]);
  });
});

describe('FakeAtlassianTransport faults', () => {
  it('applies faults in order, to matching requests only, as many times as asked', async () => {
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES)
      .inject({ kind: 'STATUS', status: 403 }, { match: { path: /\/versions$/ } })
      .inject(
        { kind: 'UNAVAILABLE', retryAfter: '7' },
        { match: { product: 'CONFLUENCE' }, times: 2 },
      );
    const page = get('/wiki/api/v2/pages/163842');
    const versions = get('/wiki/api/v2/pages/163842/versions');
    const statuses: number[] = [];
    for (const request of [page, versions, page, page, versions]) {
      statuses.push((await fake.send(request, options())).status);
    }
    expect(statuses).toEqual([503, 403, 503, 200, 200]);
    expect(fake.calls.map((c) => c.outcome)).toEqual([
      'UNAVAILABLE',
      'STATUS',
      'UNAVAILABLE',
      'REPLAYED',
      'REPLAYED',
    ]);
    expect(fake.pendingFaults).toBe(0);
  });

  it('puts Retry-After on 429 and 503', async () => {
    const fake = new FakeAtlassianTransport()
      .inject({ kind: 'RATE_LIMITED' })
      .inject({ kind: 'RATE_LIMITED', retryAfter: 'Wed, 10 Dec 2026 12:00:30 GMT' })
      .inject({ kind: 'UNAVAILABLE', retryAfter: '3' });
    const headers: (string | null)[] = [];
    for (let i = 0; i < 3; i += 1) {
      headers.push(
        (await fake.send(get('/wiki/api/v2/spaces'), options())).headers.get('Retry-After'),
      );
    }
    expect(headers).toEqual(['1', 'Wed, 10 Dec 2026 12:00:30 GMT', '3']);
  });

  it('hangs after send until the signal aborts, then rejects', async () => {
    const fake = new FakeAtlassianTransport().inject({ kind: 'TIMEOUT_AFTER_SEND' });
    const controller = new AbortController();
    const pending = fake.send(get('/wiki/api/v2/spaces'), options(controller.signal));
    let settled = false;
    void pending.catch(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(fake.calls).toHaveLength(1);
    controller.abort();
    await expect(pending).rejects.toThrow('aborted after send');
  });

  it('rejects a refused connection as not sent and a reset as after send', async () => {
    const fake = new FakeAtlassianTransport()
      .inject({ kind: 'CONNECT_REFUSED' })
      .inject({ kind: 'CONNECTION_RESET' });
    const refused = await fake.send(get('/wiki/api/v2/spaces'), options()).catch((e: unknown) => e);
    const reset = await fake.send(get('/wiki/api/v2/spaces'), options()).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(TransportError);
    expect((refused as TransportError).phase).toBe('NOT_SENT');
    expect(reset).not.toBeInstanceOf(TransportError);
  });

  it('refuses a nonsensical repeat count', () => {
    const fake = new FakeAtlassianTransport();
    expect(() => fake.inject({ kind: 'UNAVAILABLE' }, { times: 0 })).toThrow(RangeError);
    expect(() => fake.inject({ kind: 'UNAVAILABLE' }, { times: Number.NaN })).toThrow(RangeError);
  });

  it('forgets faults and calls on reset, keeping recordings', async () => {
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES).inject(
      { kind: 'UNAVAILABLE' },
      { times: Number.POSITIVE_INFINITY },
    );
    await fake.send(get('/wiki/api/v2/spaces/98306'), options());
    fake.reset();
    expect(fake.calls).toEqual([]);
    expect((await fake.send(get('/wiki/api/v2/spaces/98306'), options())).status).toBe(200);
  });
});

describe('FakeAtlassianTransport through the gateway pipeline (design §5.3)', () => {
  type Space = { readonly id: string };
  const readSpace: UpstreamRequest<Space> = {
    ...get('/wiki/api/v2/spaces/98306'),
    operation: 'confluence.getSpace',
    kind: 'READ',
    schema: {
      safeParse: (input) => {
        const id = (input as { id?: unknown } | null)?.id;
        return typeof id === 'string' ? { success: true, data: { id } } : { success: false };
      },
    },
  };
  const writeIssue: UpstreamRequest<Space> = {
    ...readSpace,
    product: 'JIRA',
    method: 'POST',
    path: '/rest/api/3/issue',
    body: { fields: {} },
    operation: 'jira.createIssue',
    kind: 'WRITE',
  };
  const jobRead: GatewayCall = {
    ctx: contextFor(PRINCIPALS.SYSTEM_JOB),
    operationClass: 'SOURCE_VERSION_METADATA',
    as: 'APP',
  };
  const userWrite: GatewayCall = { ctx: USER, operationClass: 'WORK_ITEM_WRITE', as: 'USER' };

  async function outcome(fault: FakeFault, call: GatewayCall, request: UpstreamRequest<Space>) {
    const time = new ManualTime();
    const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES).inject(fault);
    const core = createGatewayCore({ transport: fake, clock: time, scheduler: time });
    const error = await time.run(core.execute(call, request)).catch((e: unknown) => e);
    if (!(error instanceof GatewayError)) throw new Error('expected a GatewayError');
    return [error.code, error.detail.row, error.detail.writeOutcome];
  }

  it.each<[FakeFault, unknown[], unknown[]]>([
    [
      { kind: 'RATE_LIMITED' },
      ['RATE_LIMITED', 'HTTP_429'],
      ['RATE_LIMITED', 'HTTP_429', 'FAILED_RETRYABLE'],
    ],
    [
      { kind: 'UNAVAILABLE' },
      ['SOURCE_UNAVAILABLE', 'NOT_PROCESSED'],
      ['SOURCE_UNAVAILABLE', 'NOT_PROCESSED', 'FAILED_RETRYABLE'],
    ],
    [
      { kind: 'STATUS', status: 404 },
      ['NOT_FOUND', 'HTTP_404'],
      ['NOT_FOUND', 'HTTP_404', 'FAILED_PERMANENT'],
    ],
    [
      { kind: 'TIMEOUT_AFTER_SEND' },
      ['SOURCE_UNAVAILABLE', 'AMBIGUOUS'],
      ['EXTERNAL_RESULT_UNKNOWN', 'AMBIGUOUS', 'UNKNOWN'],
    ],
    [
      { kind: 'CONNECTION_RESET' },
      ['SOURCE_UNAVAILABLE', 'AMBIGUOUS'],
      ['EXTERNAL_RESULT_UNKNOWN', 'AMBIGUOUS', 'UNKNOWN'],
    ],
    [
      { kind: 'CONNECTION_RESET', during: 'BODY' },
      ['SOURCE_UNAVAILABLE', 'AMBIGUOUS'],
      ['EXTERNAL_RESULT_UNKNOWN', 'AMBIGUOUS', 'UNKNOWN'],
    ],
    [
      { kind: 'CONNECT_REFUSED' },
      ['SOURCE_UNAVAILABLE', 'NOT_PROCESSED'],
      ['SOURCE_UNAVAILABLE', 'NOT_PROCESSED', 'FAILED_RETRYABLE'],
    ],
  ])('%o maps to the design row for reads and writes', async (fault, read, write) => {
    expect(await outcome(fault, jobRead, readSpace)).toEqual([...read, undefined]);
    expect(await outcome(fault, userWrite, writeIssue)).toEqual(write);
  });
});
