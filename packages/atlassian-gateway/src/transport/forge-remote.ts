import type { Clock } from '@procedureos/contracts';
import { isSafeRelativePath } from '../http/request.js';
import { nowMs } from '../http/scheduler.js';
import { discard } from '../http/size-guard.js';
import type { GatewayMode } from '../policy/operation-class.js';
import type { ForgeToken, TokenLookup, TokenProvider } from './token-provider.js';
import { TransportError, TransportRefusal } from './transport.js';
import type {
  AtlassianProduct,
  AtlassianTransport,
  HttpMethod,
  TransportRefusalReason,
  TransportRequest,
  TransportResponse,
} from './transport.js';

/**
 * Forge Remote transport (D-10 transport (b); S15 design §5.4; S15-DR-012, S15-DR-018,
 * S15-DR-019): bearer calls to the Atlassian API with the user or system token Forge delivered to
 * the remote. The base URL comes from the verified FIT's `cloudId`; a token goes only to an
 * allow-listed host and never across a redirect.
 */

/**
 * The API base for bearer calls, `{base}/{product}/{cloudId}`, per design §5.4. JSM's REST API is
 * served from the Jira site. [VERIFY: SPK-01 Q06]: not yet exercised with Forge-delivered tokens.
 */
export const FORGE_REMOTE_API: {
  readonly base: string;
  readonly products: Readonly<Record<AtlassianProduct, string>>;
} = Object.freeze({
  base: 'https://api.atlassian.com/ex',
  products: Object.freeze({ JIRA: 'jira', CONFLUENCE: 'confluence', JSM: 'jira' }),
});

/** S15-DR-019: the only hosts a token may be sent to. Code, not configuration. */
export const ATLASSIAN_API_HOSTS: ReadonlySet<string> = new Set(['api.atlassian.com']);

/** A path segment; Atlassian cloud IDs are UUIDs, so this only refuses what could alter the URL. */
const CLOUD_ID = /^[A-Za-z0-9-]{1,64}$/;

/** HTTPS on the default port to an allow-listed host, with no credentials in the URL. */
export function isAllowedApiUrl(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    ATLASSIAN_API_HOSTS.has(url.hostname) &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

/**
 * The upstream URL for a request against one site, or `null` when the site ID or path could steer
 * it off `{base}/{product}/{cloudId}/` or off the allow-list.
 */
export function forgeRemoteUrl(
  request: Pick<TransportRequest, 'product' | 'path' | 'query'>,
  cloudId: string,
): URL | null {
  if (!CLOUD_ID.test(cloudId) || !isSafeRelativePath(request.path)) return null;
  const base = `${FORGE_REMOTE_API.base}/${FORGE_REMOTE_API.products[request.product]}/${cloudId}`;
  let url: URL;
  try {
    url = new URL(`${base}${request.path}`);
  } catch {
    return null;
  }
  for (const [name, value] of Object.entries(request.query ?? {})) {
    url.searchParams.set(name, value);
  }
  return isAllowedApiUrl(url) && url.href.startsWith(`${base}/`) ? url : null;
}

/** The `fetch` options this transport passes; `globalThis.fetch` satisfies `FetchLike`. */
export type FetchInit = {
  readonly method: HttpMethod;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  /** A followed redirect could carry the bearer token to another host. */
  readonly redirect: 'manual';
};

export type FetchLike = (url: string, init: FetchInit) => Promise<TransportResponse>;

export type ForgeRemoteTransportOptions = {
  /** Injected so tests never reach the network; production passes `globalThis.fetch`. */
  readonly fetch: FetchLike;
  readonly tokens: TokenProvider;
  readonly clock: Clock;
};

/** `fetch` failure causes that show the request never left (DNS, connect, TLS). */
const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
]);

/** Anything not known to be pre-send counts as after-send, so a write's outcome stays unknown. */
function failurePhase(error: unknown): 'NOT_SENT' | 'AFTER_SEND' {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  const code: unknown =
    typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' && NOT_SENT_CODES.has(code) ? 'NOT_SENT' : 'AFTER_SEND';
}

function refusalFor(
  as: GatewayMode,
  lookup: Exclude<TokenLookup['kind'], 'OK'>,
): TransportRefusalReason {
  // E-01: only an absent user token is UNAUTHENTICATED; an expired one is a transient gap.
  return as === 'USER' && lookup === 'MISSING' ? 'NO_USER_TOKEN' : 'TOKEN_UNAVAILABLE';
}

export function createForgeRemoteTransport(
  options: ForgeRemoteTransportOptions,
): AtlassianTransport {
  const { tokens, clock } = options;

  const fetchWith = async (
    url: URL,
    request: TransportRequest,
    token: ForgeToken,
    signal: AbortSignal,
  ): Promise<TransportResponse> => {
    const body = request.body === undefined ? undefined : JSON.stringify(request.body);
    try {
      return await options.fetch(url.href, {
        method: request.method,
        headers: {
          authorization: token.authorization(),
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body }),
        signal,
        redirect: 'manual',
      });
    } catch (error) {
      // No cause is kept: nothing from the failed request, headers included, travels further.
      throw new TransportError(failurePhase(error), 'forge remote request failed');
    }
  };

  return {
    kind: 'FORGE_REMOTE',
    async send(request, { as, ctx, signal }) {
      const url = forgeRemoteUrl(request, ctx.cloudId);
      if (url === null) throw new TransportRefusal('HOST_NOT_ALLOWED');
      const first = tokens.acquire(as, ctx);
      if (first.kind !== 'OK') throw new TransportRefusal(refusalFor(as, first.kind));

      const response = await fetchWith(url, request, first.token, signal);
      if (response.status !== 401) return response;

      // The token may have expired mid-request: one retry, and only with a fresher token in scope.
      const fresh = tokens.acquire(as, ctx);
      if (fresh.kind === 'OK' && !fresh.token.sameAs(first.token)) {
        void discard(response.body);
        return fetchWith(url, request, fresh.token, signal);
      }
      if (first.token.usableAt(nowMs(clock))) return response;
      void discard(response.body);
      throw new TransportRefusal('TOKEN_UNAVAILABLE');
    },
  };
}
