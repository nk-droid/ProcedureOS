import type { Principal } from '@procedureos/contracts';
import type { GatewayCall } from '../../src/call.js';
import type { GatewayHooks, GatewayRequestSignal } from '../../src/hooks.js';
import { createGatewayCore } from '../../src/http/request.js';
import type { GatewayCoreOptions } from '../../src/http/request.js';
import { createJiraClient } from '../../src/jira/client.js';
import type { GatewayMode, GatewayOperationClass } from '../../src/policy/operation-class.js';
import type {
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '../../src/transport/transport.js';
import { contextFor } from './context.js';
import { ManualTime } from './manual-time.js';
import type { RecordedCall, Reply } from './scripted-transport.js';
import { json } from './scripted-transport.js';

/** Answers every request through `handle`, which can route on path, method and body. */
export class RoutingTransport implements AtlassianTransport {
  readonly kind = 'FORGE_REMOTE' as const;
  readonly calls: RecordedCall[] = [];
  readonly #time: ManualTime;
  #handle: Reply;

  constructor(time: ManualTime, handle: Reply) {
    this.#time = time;
    this.#handle = handle;
  }

  set handle(handle: Reply) {
    this.#handle = handle;
  }

  send(request: TransportRequest, options: TransportSendOptions): Promise<TransportResponse> {
    this.calls.push({ request, as: options.as, atMs: this.#time.ms });
    return this.#handle(request, options);
  }
}

export const RULE = {
  connectionId: 'ixn_01JF0000000000000000000000',
  ruleKey: 'capa-issue',
} as const;

export const callAs = (
  principal: Principal,
  operationClass: GatewayOperationClass,
  as: GatewayMode,
  extra: Partial<GatewayCall> = {},
): GatewayCall => ({ ctx: contextFor(principal), operationClass, as, ...extra });

/** A gateway core and a Jira client factory over a routing transport and manual time. */
export function jiraSetup(handle: Reply, options: Partial<GatewayCoreOptions> = {}) {
  const time = new ManualTime();
  const transport = new RoutingTransport(time, handle);
  const requests: GatewayRequestSignal[] = [];
  const hooks: GatewayHooks = { onRequest: (signal) => requests.push(signal) };
  const core = createGatewayCore({
    transport,
    clock: time,
    scheduler: time,
    random: () => 0.5,
    hooks,
    policyFacts: () =>
      Promise.resolve({ registerScopeApproved: true, ruleCoversTarget: true, optIn: true }),
    ...options,
  });
  const client = (call: GatewayCall) => createJiraClient({ core, clock: time }, call);
  const settle = <T>(promise: Promise<T>): Promise<T> => time.run(promise);
  const failure = (promise: Promise<unknown>): Promise<unknown> =>
    time.run(promise).then(
      () => {
        throw new Error('expected the call to fail');
      },
      (error: unknown) => error,
    );
  return { time, transport, core, client, settle, failure, requests };
}

/** A Jira issue body as `GET /issue` or search returns it. [VERIFY: SPK-03 Q02] */
export function issueJson(
  id: number | string,
  overrides: { readonly fields?: Readonly<Record<string, unknown>>; readonly key?: string } = {},
) {
  return {
    id: String(id),
    key: overrides.key ?? `QA-${String(id)}`,
    self: `https://example.invalid/rest/api/3/issue/${String(id)}`,
    fields: {
      project: { id: '10000', key: 'QA', name: 'Quality' },
      status: {
        name: 'In Review',
        id: '3',
        statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' },
      },
      updated: '2026-12-10T13:30:00.000+0100',
      ...overrides.fields,
    },
  };
}

type SearchBody = { readonly maxResults: number; readonly nextPageToken?: string };

/**
 * `POST /search/jql` over `total` matching issues with IDs 20000…: tokens are `p<offset>`, the last
 * page carries `isLast: true` and no token. `fault(page)` may replace a page's reply.
 */
export function fakeSearch(total: number, fault?: (page: number) => Reply | undefined): Reply {
  let page = 0;
  return (request, options) => {
    const replaced = fault?.(page);
    page += 1;
    if (replaced !== undefined) return replaced(request, options);
    const body = request.body as SearchBody;
    const start = body.nextPageToken === undefined ? 0 : Number(body.nextPageToken.slice(1));
    const count = Math.max(0, Math.min(body.maxResults, total - start));
    const issues = Array.from({ length: count }, (_, i) => issueJson(20_000 + start + i));
    const next = start + count;
    return json(
      200,
      next < total
        ? { issues, nextPageToken: `p${String(next)}`, isLast: false }
        : { issues, isLast: true },
    )(request, options);
  };
}
