import type { TenantId } from '@procedureos/contracts';
import type { GatewayTransportKind } from '../call.js';
import { isSafeRelativePath } from '../http/request.js';
import type { GatewayMode } from '../policy/operation-class.js';
import { TransportError, TransportRefusal } from '../transport/transport.js';
import type {
  AtlassianProduct,
  AtlassianTransport,
  HttpMethod,
  TransportRequest,
  TransportResponse,
  TransportSendOptions,
} from '../transport/transport.js';
import { response } from './responses.js';

/**
 * Fake Atlassian transport for consumers of IF-10 (S15 design §2.1 `testing/`, T15-011). It
 * replays recorded exchanges and lets a test program faults: 429 with `Retry-After`, 503, a
 * timeout after the request was sent, a reset connection and a refused connection. It implements
 * the same `AtlassianTransport` port as the Forge transports, so code under test runs the real
 * gateway pipeline (policy, limiter, breaker, size guard, schemas, error mapping) on top of it.
 */

/** What a recorded request must match. Anything a recording leaves out matches any value. */
export type RecordedRequest = {
  readonly product: AtlassianProduct;
  readonly method: HttpMethod;
  /** Exact product-relative path, e.g. `/rest/api/3/issue/10001`. */
  readonly path: string;
  /** Query parameters the request must carry with exactly these values. */
  readonly query?: Readonly<Record<string, string>>;
  /** Top-level body fields the request must carry with these values (compared as JSON). */
  readonly body?: Readonly<Record<string, unknown>>;
};

export type RecordedResponse = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** Sent as JSON; absent for an empty body. */
  readonly body?: unknown;
};

/** One request and the response it gets. Fixtures are synthetic or sanitized recordings. */
export type RecordedExchange = {
  /** Shown in `calls`, e.g. `jira.getIssue 10001`. */
  readonly name: string;
  readonly request: RecordedRequest;
  readonly response: RecordedResponse;
};

/** A programmable failure (S15 design §5.3 rows). */
export type FakeFault =
  /** 429 with `Retry-After` (delay-seconds or an HTTP-date; default `1`). */
  | { readonly kind: 'RATE_LIMITED'; readonly retryAfter?: string }
  /** 503, optionally with `Retry-After`. */
  | { readonly kind: 'UNAVAILABLE'; readonly retryAfter?: string }
  /** Any status with an empty body, e.g. 401, 403, 500. */
  | {
      readonly kind: 'STATUS';
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
    }
  /** The request was sent and nothing comes back until the gateway gives up and aborts. */
  | { readonly kind: 'TIMEOUT_AFTER_SEND' }
  /**
   * The connection drops after the request was sent: before any response, or (`BODY`) after a
   * 200 status line while the body streams.
   */
  | { readonly kind: 'CONNECTION_RESET'; readonly during?: 'RESPONSE' | 'BODY' }
  /** Nothing was sent (DNS, connect or TLS failure). */
  | { readonly kind: 'CONNECT_REFUSED' };

export type FakeFaultKind = FakeFault['kind'];

/** Which requests a fault applies to: fields to compare, or a predicate. */
export type FaultMatcher =
  | {
      readonly product?: AtlassianProduct;
      readonly method?: HttpMethod;
      readonly path?: string | RegExp;
    }
  | ((request: TransportRequest) => boolean);

export type FaultOptions = {
  /** Default: every request. */
  readonly match?: FaultMatcher;
  /** How many matching requests fail; default 1. `Infinity` keeps failing. */
  readonly times?: number;
};

/** One request the fake received and what it did with it. */
export type FakeCall = {
  readonly request: TransportRequest;
  readonly as: GatewayMode;
  readonly tenantId: TenantId;
  readonly cloudId: string;
  /** `REPLAYED` (with the exchange name), `UNMATCHED` (answered 404) or the fault applied. */
  readonly outcome: 'REPLAYED' | 'UNMATCHED' | FakeFaultKind;
  readonly exchange?: string;
};

export type FakeTransportOptions = {
  /** Reported in `meta.transport`; default `FORGE_REMOTE`. */
  readonly kind?: GatewayTransportKind;
};

type ArmedFault = { readonly fault: FakeFault; readonly match: FaultMatcher; remaining: number };

/** JSON with object keys sorted, so field order never decides a match. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/** The number of constraints a recording places, or `-1` when the request does not match it. */
function specificity(recorded: RecordedRequest, request: TransportRequest): number {
  if (
    recorded.product !== request.product ||
    recorded.method !== request.method ||
    recorded.path !== request.path
  ) {
    return -1;
  }
  let score = 0;
  for (const [name, value] of Object.entries(recorded.query ?? {})) {
    if (request.query?.[name] !== value) return -1;
    score += 1;
  }
  const fields = recorded.body ?? {};
  if (Object.keys(fields).length > 0) {
    const body = request.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return -1;
    const record: Readonly<Record<string, unknown>> = body;
    for (const [name, value] of Object.entries(fields)) {
      if (!Object.hasOwn(record, name) || canonical(record[name]) !== canonical(value)) return -1;
      score += 1;
    }
  }
  return score;
}

function matches(matcher: FaultMatcher, request: TransportRequest): boolean {
  if (typeof matcher === 'function') return matcher(request);
  if (matcher.product !== undefined && matcher.product !== request.product) return false;
  if (matcher.method !== undefined && matcher.method !== request.method) return false;
  const { path } = matcher;
  if (path === undefined) return true;
  return typeof path === 'string' ? path === request.path : path.test(request.path);
}

/** A body that delivers part of a JSON document and then fails like a dropped connection. */
function brokenBody(): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) {
        controller.error(new Error('ECONNRESET'));
        return;
      }
      sent = true;
      controller.enqueue(new TextEncoder().encode('{"partial":'));
    },
  });
}

/** Rejects once `signal` aborts, as `fetch` does; never resolves. */
function untilAborted(signal: AbortSignal): Promise<TransportResponse> {
  return new Promise((_resolve, reject) => {
    const abort = (): void => {
      reject(new Error('aborted after send'));
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function faultResponse(fault: FakeFault, signal: AbortSignal): Promise<TransportResponse> {
  switch (fault.kind) {
    case 'RATE_LIMITED':
      return Promise.resolve(response(429, null, { 'retry-after': fault.retryAfter ?? '1' }));
    case 'UNAVAILABLE':
      return Promise.resolve(
        response(
          503,
          null,
          fault.retryAfter === undefined ? {} : { 'retry-after': fault.retryAfter },
        ),
      );
    case 'STATUS':
      return Promise.resolve(response(fault.status, null, fault.headers ?? {}));
    case 'TIMEOUT_AFTER_SEND':
      return untilAborted(signal);
    case 'CONNECTION_RESET':
      return fault.during === 'BODY'
        ? Promise.resolve(response(200, brokenBody(), { 'content-type': 'application/json' }))
        : Promise.reject(new Error('socket hang up'));
    case 'CONNECT_REFUSED':
      return Promise.reject(new TransportError('NOT_SENT', 'connect ECONNREFUSED'));
  }
}

export class FakeAtlassianTransport implements AtlassianTransport {
  readonly kind: GatewayTransportKind;
  readonly #exchanges: RecordedExchange[];
  readonly #faults: ArmedFault[] = [];
  readonly #calls: FakeCall[] = [];

  constructor(exchanges: readonly RecordedExchange[] = [], options: FakeTransportOptions = {}) {
    this.kind = options.kind ?? 'FORGE_REMOTE';
    this.#exchanges = [...exchanges];
  }

  /** Every request received, in order. */
  get calls(): readonly FakeCall[] {
    return [...this.#calls];
  }

  /** Requests no recording matched (each was answered 404). */
  get unmatched(): readonly FakeCall[] {
    return this.#calls.filter((call) => call.outcome === 'UNMATCHED');
  }

  /** Faults still armed. */
  get pendingFaults(): number {
    return this.#faults.filter((armed) => armed.remaining > 0).length;
  }

  /** Adds recordings; a later recording wins over an earlier one of equal specificity. */
  record(...exchanges: readonly RecordedExchange[]): this {
    this.#exchanges.unshift(...exchanges);
    return this;
  }

  /** Arms a fault for the next matching request(s). Faults apply in the order they were armed. */
  inject(fault: FakeFault, options: FaultOptions = {}): this {
    const times = options.times ?? 1;
    if (!(times >= 1)) throw new RangeError('times must be at least 1');
    this.#faults.push({ fault, match: options.match ?? (() => true), remaining: times });
    return this;
  }

  /** Disarms every fault and forgets the calls; recordings stay. */
  reset(): void {
    this.#faults.length = 0;
    this.#calls.length = 0;
  }

  send(request: TransportRequest, options: TransportSendOptions): Promise<TransportResponse> {
    const { as, ctx, signal } = options;
    // Same refusal as the real transport: only fixed-template paths ever leave the gateway.
    if (!isSafeRelativePath(request.path)) {
      return Promise.reject(new TransportRefusal('HOST_NOT_ALLOWED'));
    }
    const base = { request, as, tenantId: ctx.tenantId, cloudId: ctx.cloudId };
    if (signal.aborted) {
      return Promise.reject(new TransportError('NOT_SENT', 'aborted before send'));
    }

    const armed = this.#faults.find((f) => f.remaining > 0 && matches(f.match, request));
    if (armed !== undefined) {
      armed.remaining -= 1;
      this.#calls.push({ ...base, outcome: armed.fault.kind });
      return faultResponse(armed.fault, signal);
    }

    let best: RecordedExchange | undefined;
    let bestScore = -1;
    for (const exchange of this.#exchanges) {
      const score = specificity(exchange.request, request);
      if (score > bestScore) {
        best = exchange;
        bestScore = score;
      }
    }
    if (best === undefined) {
      this.#calls.push({ ...base, outcome: 'UNMATCHED' });
      return Promise.resolve(response(404, null));
    }
    this.#calls.push({ ...base, outcome: 'REPLAYED', exchange: best.name });
    const { status, headers = {}, body } = best.response;
    const text = body === undefined ? null : JSON.stringify(body);
    const contentType: Readonly<Record<string, string>> =
      text === null ? {} : { 'content-type': 'application/json' };
    return Promise.resolve(response(status, text, { ...contentType, ...headers }));
  }
}
