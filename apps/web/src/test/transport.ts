import type { QueryClient } from '@tanstack/react-query';
import { createDataLayer } from '../app/AppDataProvider.js';
import type { DataLayer } from '../app/AppDataProvider.js';
import { createPosClient } from '../app/bridge/posClient.js';
import type { Transport, TransportRequest, TransportResponse } from '../app/bridge/transport.js';
import { createPosQueryClient } from '../app/query/queryClient.js';
import { createSampleStore } from '../app/sample/sampleStore.js';
import type { SampleStore } from '../app/sample/sampleStore.js';

export const SERVER_CORRELATION_ID = `cor_${'01JSERVER'.padEnd(26, '0')}`;

export function okResponse(result: unknown): TransportResponse {
  return { status: 200, body: { ok: true, result, correlationId: SERVER_CORRELATION_ID } };
}

export function errResponse(
  code: string,
  extra: Readonly<Record<string, unknown>> = {},
): TransportResponse {
  return {
    status: 200,
    body: {
      ok: false,
      error: {
        code,
        message: 'Server text',
        messageKey: 'pos.error.internal',
        retryable: false,
        correlationId: SERVER_CORRELATION_ID,
        ...extra,
      },
    },
  };
}

export type Answer = TransportResponse | Error | 'hang';

/**
 * A transport answering per operation name from `routes` (a function receives the call count),
 * recording every request.
 */
export function fakeTransport(
  routes: Readonly<Record<string, Answer | ((call: number) => Answer)>>,
): { readonly transport: Transport; readonly requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  const calls = new Map<string, number>();
  const transport: Transport = (request) => {
    requests.push(request);
    const name = request.path.slice(request.path.lastIndexOf('/') + 1);
    const call = (calls.get(name) ?? 0) + 1;
    calls.set(name, call);
    const route = routes[name];
    const answer =
      route === undefined
        ? errResponse('NOT_FOUND')
        : typeof route === 'function'
          ? route(call)
          : route;
    if (answer === 'hang') return new Promise(() => undefined);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { transport, requests };
}

/** The production data layer over a fake transport; queries do not retry unless asked. */
export function testDataLayer(
  transport: Transport,
  queryClient: QueryClient = createPosQueryClient(),
  sample: SampleStore = createSampleStore({ storage: null }),
): DataLayer {
  return createDataLayer(
    (hooks) => createPosClient({ transport, guardMode: 'throw', ...hooks }),
    queryClient,
    sample,
  );
}

export function noRetryQueryClient(): QueryClient {
  const client = createPosQueryClient();
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    queries: { ...client.getDefaultOptions().queries, retry: false },
  });
  return client;
}
