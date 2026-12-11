import type { TrustedContext } from '@procedureos/contracts';
import type { GatewayCall } from '../../src/call.js';
import { createConfluenceClient } from '../../src/confluence/client.js';
import type { ConfluenceClient } from '../../src/confluence/client.js';
import { GatewayError } from '../../src/errors/gateway-error.js';
import type { GatewayHooks } from '../../src/hooks.js';
import { createGatewayCore } from '../../src/http/request.js';
import { createJiraClient } from '../../src/jira/client.js';
import type { JiraClient } from '../../src/jira/client.js';
import type { GatewayMode, GatewayOperationClass } from '../../src/policy/operation-class.js';
import { PRINCIPALS, contextFor } from '../../src/testing/context.js';
import { ManualTime } from '../../src/testing/manual-time.js';
import { response } from '../../src/testing/responses.js';
import { createForgeRemoteTransport } from '../../src/transport/forge-remote.js';
import {
  RequestTokenScope,
  TokenLeaseStore,
  createTokenProvider,
} from '../../src/transport/token-provider.js';
import type { RequestTokenSource } from '../../src/transport/token-provider.js';
import { FakeFetch } from './fake-fetch.js';
import type { FetchReply } from './fake-fetch.js';

/**
 * The gateway as production assembles it (clients, core, Forge Remote transport, token provider)
 * with only `fetch` faked, for the T15-033 security suite. Nothing reaches a network.
 */

export const USER_TOKEN = 'canary-user-token-Zq81';
export const SYSTEM_TOKEN = 'canary-system-token-Rt52';
export const CLOUD_ID = 'cloud-1';
export const API_ORIGIN = 'https://api.atlassian.com';

/** A JSON reply with `status`; the default body is a typical Atlassian error. */
export const reply =
  (status: number, body: unknown = { errorMessages: ['Not found'] }): FetchReply =>
  () =>
    Promise.resolve(response(status, JSON.stringify(body), { 'content-type': 'application/json' }));

export type SecurityGatewayOptions = {
  readonly replies?: readonly FetchReply[];
  readonly hooks?: GatewayHooks;
  /** The site the delivered tokens belong to; the call context's site may differ. */
  readonly tokenCloudId?: string;
};

export type SecurityGateway = ReturnType<typeof securityGateway>;

/**
 * One scope for every gateway: each `AsyncLocalStorage` left alive slows every later async step,
 * and the fuzz runs build thousands of gateways. Calls still run in their own `scope.run`.
 */
const scope = new RequestTokenScope();

export function securityGateway(options: SecurityGatewayOptions = {}) {
  const time = new ManualTime();
  const leases = new TokenLeaseStore(time);
  const tokens = createTokenProvider({ scope, leases, clock: time });
  const fake = new FakeFetch(options.replies ?? [reply(404)]);
  const transport = createForgeRemoteTransport({ fetch: fake.fetch, tokens, clock: time });
  const core = createGatewayCore({
    transport,
    clock: time,
    scheduler: time,
    random: () => 0.5,
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  });
  const source: RequestTokenSource = {
    cloudId: options.tokenCloudId ?? CLOUD_ID,
    receivedAt: time.now(),
    read: (as) => (as === 'USER' ? USER_TOKEN : SYSTEM_TOKEN),
  };

  const call = (
    operationClass: GatewayOperationClass = 'DISPLAY_READ',
    as: GatewayMode = 'USER',
    ctx: TrustedContext = contextFor(PRINCIPALS.USER),
  ): GatewayCall => ({ ctx, operationClass, as });

  return {
    time,
    leases,
    fake,
    core,
    call,
    jira: (c: GatewayCall = call()): JiraClient => createJiraClient({ core, clock: time }, c),
    confluence: (c: GatewayCall = call()): ConfluenceClient => createConfluenceClient(core, c),
    /** Runs a gateway call inside the request's token scope, on virtual time. */
    run: <T>(fn: () => Promise<T>): Promise<T> => time.run(scope.run(source, fn)),
    /** The URLs fetched so far, parsed. */
    urls: (): URL[] => fake.calls.map((c) => new URL(c.url)),
  };
}

/** The error a gateway call fails with; throws when it succeeds. */
export async function failureOf(
  gateway: SecurityGateway,
  fn: () => Promise<unknown>,
): Promise<unknown> {
  try {
    await gateway.run(fn);
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

/** The `GatewayError` code of a failed call, or `'OK'`. */
export async function codeOf(
  gateway: SecurityGateway,
  fn: () => Promise<unknown>,
): Promise<string> {
  try {
    await gateway.run(fn);
    return 'OK';
  } catch (error) {
    if (error instanceof GatewayError) return error.code;
    throw error;
  }
}

/** Unicode look-alikes of ASCII ID characters: each must be refused by ASCII-only validators. */
export const LOOKALIKES = Object.freeze({
  digits: [
    '١٠٠٠١', // Arabic-Indic ١٠٠٠١
    '۱۰۰۰۱', // Extended Arabic-Indic ۱۰۰۰۱
    '१०००१', // Devanagari १०००१
    '１０００１', // Fullwidth １０００１
    '\u{1d7cf}\u{1d7ce}\u{1d7ce}\u{1d7ce}\u{1d7cf}', // Mathematical bold 𝟏𝟎𝟎𝟎𝟏
    '1000¹', // superscript one
    '1000①', // circled one
    '1000๑', // Thai digit one
  ],
  letters: [
    'АBC', // Cyrillic А
    'AΒC', // Greek Β
    'ＡＢＣ', // Fullwidth ＡＢＣ
    'ABK', // Kelvin sign
    'ABı', // dotless i
    'ÁBC', // combining acute accent
  ],
  separators: [
    '‐', // hyphen
    '‑', // non-breaking hyphen
    '−', // minus sign
    '－', // fullwidth hyphen-minus
    '–', // en dash
    ' ', // no-break space
    '​', // zero-width space
    '‍', // zero-width joiner
    '⁠', // word joiner
    '﻿', // byte-order mark
  ],
});
