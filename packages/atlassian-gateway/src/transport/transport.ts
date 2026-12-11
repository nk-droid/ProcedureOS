import type { JsonValue, TrustedContext } from '@procedureos/contracts';
import type { GatewayTransportKind } from '../call.js';
import type { GatewayMode } from '../policy/operation-class.js';

/**
 * Transport port (S15 design §2.1, §5.4). A `fetch`-like seam: the Forge function transport
 * (`asUser()`/`asApp()`) and the Forge Remote bearer-token transport (T15-006) implement it; the
 * HTTP core never sees a token or a base URL.
 */

export const ATLASSIAN_PRODUCTS = ['JIRA', 'CONFLUENCE', 'JSM'] as const;
export type AtlassianProduct = (typeof ATLASSIAN_PRODUCTS)[number];

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export type TransportRequest = {
  readonly product: AtlassianProduct;
  readonly method: HttpMethod;
  /**
   * Product-relative path from a fixed template with validated, URI-encoded parameters, e.g.
   * `/rest/api/3/issue/10001` (S15-DR-019). Never a URL; the transport owns the base.
   */
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: JsonValue;
};

/** The parts of a `fetch` `Response` the core reads. */
export type TransportResponse = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ReadableStream<Uint8Array> | null;
};

export type TransportSendOptions = {
  readonly as: GatewayMode;
  readonly ctx: TrustedContext;
  /** Aborts at the per-call timeout, the call deadline or when the size cap is passed. */
  readonly signal: AbortSignal;
};

export type AtlassianTransport = {
  readonly kind: GatewayTransportKind;
  send(request: TransportRequest, options: TransportSendOptions): Promise<TransportResponse>;
};

/**
 * A transport failure with a known phase. `NOT_SENT` (DNS, connect, TLS, missing token): nothing
 * reached Atlassian, so a write may be retried. Anything else thrown counts as after-send, which
 * makes a write's outcome unknown.
 */
export class TransportError extends Error {
  readonly phase: 'NOT_SENT' | 'AFTER_SEND';

  constructor(phase: 'NOT_SENT' | 'AFTER_SEND', message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TransportError';
    this.phase = phase;
  }
}
