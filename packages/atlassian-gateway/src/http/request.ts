import type { Clock, TenantId } from '@procedureos/contracts';
import { callProfile } from '../call.js';
import type { GatewayCall, GatewayMeta, GatewayTransportKind } from '../call.js';
import { GatewayError, SampleWorkspaceCallError } from '../errors/gateway-error.js';
import { mapUpstream, upstreamError } from '../errors/map-upstream.js';
import type { UpstreamFailure } from '../errors/map-upstream.js';
import type { RequestKind, UpstreamOutcome } from '../errors/upstream-outcome.js';
import { REQUEST_EVENT, emit } from '../hooks.js';
import type { GatewayHooks } from '../hooks.js';
import { enforceContentAccess } from '../policy/content-access.js';
import type { ContentAccess } from '../policy/content-access.js';
import { authorizeCall } from '../policy/enforce.js';
import type { PolicyFactsProvider } from '../policy/enforce.js';
import type { PolicyAllow } from '../policy/principal-policy.js';
import { ATLASSIAN_PRODUCTS, TransportError, TransportRefusal } from '../transport/transport.js';
import type {
  AtlassianProduct,
  AtlassianTransport,
  TransportRequest,
  TransportResponse,
} from '../transport/transport.js';
import { INTERACTIVE_BACKOFF, fullJitterDelay, parseRetryAfter } from './backoff.js';
import type { BackoffOptions } from './backoff.js';
import { CircuitBreaker, DEFAULT_BREAKER } from './circuit-breaker.js';
import type { BreakerConfig, BreakerOutcome } from './circuit-breaker.js';
import { decodeJsonBody } from './json-body.js';
import type { ResponseSchema } from './json-body.js';
import {
  ConcurrencyLimiter,
  DEFAULT_MAX_CONCURRENCY,
  DEFAULT_RATE_LIMIT,
  TokenBucketLimiter,
} from './rate-limiter.js';
import type { RateLimitConfig } from './rate-limiter.js';
import { nowMs, sleep, systemScheduler } from './scheduler.js';
import type { Scheduler } from './scheduler.js';
import { MAX_SIZE_CAP, SIZE_CAPS, declaresTooLarge, discard, readCapped } from './size-guard.js';

/**
 * The gateway request pipeline (S15 design §5.2): policy → deadline → rate limiter → breaker →
 * transport (timeout) → size guard → schema parse → error map → inline retry (interactive reads
 * only) → meta. Policy denials and every local refusal happen before the transport is called.
 */

/** One upstream call as a client method describes it. */
export type UpstreamRequest<T> = TransportRequest & {
  /** Stable metric label, e.g. `jira.getIssue`. */
  readonly operation: string;
  /** Writes are never retried inline; an ambiguous write is `UNKNOWN`. */
  readonly kind: RequestKind;
  /** Default 2 MiB; `SIZE_CAPS.CONFLUENCE_PAGE_BODY` for page bodies; never above 5 MiB. */
  readonly sizeCapBytes?: number;
  readonly schema: ResponseSchema<T>;
  /** Default `METADATA`. `BODY` is checked against the content policy before any I/O. */
  readonly access?: ContentAccess;
};

export type GatewayResult<T> = { readonly value: T; readonly meta: GatewayMeta };

export type CallTiming = {
  /** Total budget per gateway call, retries included. */
  readonly budgetMs: number;
  /** Timeout of one transport attempt, body included. */
  readonly perCallTimeoutMs: number;
};

export type InteractiveTiming = CallTiming & {
  readonly maxRetries: number;
  /** Longest inline wait; a longer `Retry-After` fails fast with `RATE_LIMITED`. */
  readonly maxInlineDelayMs: number;
  readonly backoff: BackoffOptions;
};

export type GatewayHttpConfig = {
  readonly rateLimit: RateLimitConfig;
  readonly maxConcurrency: number;
  readonly breaker: BreakerConfig;
  readonly interactive: InteractiveTiming;
  readonly job: CallTiming;
};

/** S15-DR-021..024 defaults. */
export const DEFAULT_GATEWAY_HTTP_CONFIG: GatewayHttpConfig = Object.freeze({
  rateLimit: DEFAULT_RATE_LIMIT,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  breaker: DEFAULT_BREAKER,
  interactive: Object.freeze({
    budgetMs: 10_000,
    perCallTimeoutMs: 8_000,
    maxRetries: 2,
    maxInlineDelayMs: 5_000,
    backoff: INTERACTIVE_BACKOFF,
  }),
  job: Object.freeze({ budgetMs: 20_000, perCallTimeoutMs: 20_000 }),
});

export type GatewayCoreOptions = {
  readonly transport: AtlassianTransport;
  readonly clock: Clock;
  /** Without one, every fact-gated policy cell denies. */
  readonly policyFacts?: PolicyFactsProvider;
  readonly hooks?: GatewayHooks;
  readonly scheduler?: Scheduler;
  /** Jitter source in `[0, 1)`; `Math.random` by default. */
  readonly random?: () => number;
  /** Per-environment overrides, section by section. */
  readonly config?: Partial<GatewayHttpConfig>;
  /** Pass one shared limiter to keep a single process-wide cap across cores. */
  readonly concurrency?: ConcurrencyLimiter;
};

export type GatewayCore = {
  execute<T>(call: GatewayCall, request: UpstreamRequest<T>): Promise<GatewayResult<T>>;
  readonly limiter: TokenBucketLimiter;
  readonly breaker: CircuitBreaker;
  readonly concurrency: ConcurrencyLimiter;
  /** For results a client builds without a body, e.g. a 404 read as "absent". */
  readonly transportKind: GatewayTransportKind;
};

/** Upstream support ID header (Jira/Confluence). [VERIFY: SPK-03] */
const REQUEST_ID_HEADER = 'x-arequestid';
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PATH_SHAPE = /^(?:\/[A-Za-z0-9\-._~!$&'()*+,;=:@%]+)+\/?$/;

/**
 * Defense in depth for S15-DR-019: a product-relative path of plain segments, with no dot
 * segments or encoded separators. Clients build paths from fixed templates; this only refuses
 * what no template produces.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length > 2_048 || !PATH_SHAPE.test(path)) return false;
  return path.split('/').every((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    return decoded !== '.' && decoded !== '..' && !/[/\\]/.test(decoded);
  });
}

const breakerKey = (tenantId: TenantId, product: AtlassianProduct): string =>
  `${tenantId}|${product}`;

function splitBreakerKey(key: string): { tenantId: TenantId; product: AtlassianProduct } | null {
  const separator = key.lastIndexOf('|');
  const product = ATLASSIAN_PRODUCTS.find((p) => p === key.slice(separator + 1));
  if (separator < 0 || product === undefined) return null;
  return { tenantId: key.slice(0, separator) as TenantId, product };
}

/** A schema that throws counts as a body it could not accept. */
function safeParse<T>(
  schema: ResponseSchema<T>,
  value: unknown,
): ReturnType<ResponseSchema<T>['safeParse']> | null {
  try {
    return schema.safeParse(value);
  } catch {
    return null;
  }
}

type Budget = {
  readonly signal: AbortSignal;
  remainingMs(): number;
  dispose(): void;
};

type Sent<T> = {
  readonly outcome: UpstreamOutcome;
  /** Present only when the body passed the schema. */
  readonly parsed?: { readonly data: T };
  readonly upstreamRequestId?: string;
};

type Attempt<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: UpstreamFailure; readonly upstreamRequestId?: string };

export function createGatewayCore(options: GatewayCoreOptions): GatewayCore {
  const { transport, clock } = options;
  const config: GatewayHttpConfig = { ...DEFAULT_GATEWAY_HTTP_CONFIG, ...options.config };
  const hooks = options.hooks ?? {};
  const scheduler = options.scheduler ?? systemScheduler;
  const random = options.random ?? Math.random;
  const limiter = new TokenBucketLimiter(clock, config.rateLimit);
  const concurrency = options.concurrency ?? new ConcurrencyLimiter(config.maxConcurrency);
  const breaker = new CircuitBreaker(clock, config.breaker, ({ key, from, to }) => {
    const parts = splitBreakerKey(key);
    if (parts !== null) emit(hooks.onBreakerTransition, { ...parts, from, to });
  });

  function startBudget(deadlineMs: number): Budget {
    const controller = new AbortController();
    const cancel = scheduler.schedule(
      () => {
        controller.abort();
      },
      deadlineMs - nowMs(clock),
    );
    return {
      signal: controller.signal,
      remainingMs: () => deadlineMs - nowMs(clock),
      dispose: cancel,
    };
  }

  async function send<T>(
    call: GatewayCall,
    request: UpstreamRequest<T>,
    budget: Budget,
    perCallTimeoutMs: number,
  ): Promise<Sent<T>> {
    const controller = new AbortController();
    const onBudgetAbort = (): void => {
      controller.abort();
    };
    budget.signal.addEventListener('abort', onBudgetAbort, { once: true });
    const cancelTimer = scheduler.schedule(
      () => {
        controller.abort();
      },
      Math.min(perCallTimeoutMs, Math.max(0, budget.remainingMs())),
    );
    const timedOut = (): boolean => controller.signal.aborted;
    const capBytes = Math.min(request.sizeCapBytes ?? SIZE_CAPS.DEFAULT, MAX_SIZE_CAP);
    try {
      let response: TransportResponse;
      try {
        response = await transport.send(
          {
            product: request.product,
            method: request.method,
            path: request.path,
            ...(request.query === undefined ? {} : { query: request.query }),
            ...(request.body === undefined ? {} : { body: request.body }),
          },
          { as: call.as, ctx: call.ctx, signal: controller.signal },
        );
      } catch (error) {
        if (error instanceof TransportRefusal) {
          return { outcome: { kind: 'NOT_SENT', cause: error.reason } };
        }
        if (error instanceof TransportError && error.phase === 'NOT_SENT') {
          return { outcome: { kind: 'NOT_SENT', cause: 'CONNECT_ERROR' } };
        }
        return { outcome: { kind: 'NO_RESPONSE', cause: timedOut() ? 'TIMEOUT' : 'RESET' } };
      }

      const requestId = response.headers.get(REQUEST_ID_HEADER);
      const id =
        requestId !== null && REQUEST_ID.test(requestId) ? { upstreamRequestId: requestId } : {};
      const status = response.status;
      if (status < 200 || status > 299) {
        // Error bodies are never read, so they cannot reach a message or a log.
        void discard(response.body);
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), nowMs(clock));
        if (status === 429) {
          const signal = { tenantId: call.ctx.tenantId, product: request.product };
          emit(hooks.onRateLimited, { ...signal, source: 'upstream' });
        }
        return {
          outcome: {
            kind: 'HTTP_ERROR',
            status,
            ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
          },
          ...id,
        };
      }
      if (declaresTooLarge(response.headers.get('content-length'), capBytes)) {
        controller.abort();
        void discard(response.body);
        return { outcome: { kind: 'TOO_LARGE', status }, ...id };
      }
      const read = await readCapped(response.body, capBytes, controller.signal);
      switch (read.kind) {
        case 'TOO_LARGE':
          controller.abort();
          return { outcome: { kind: 'TOO_LARGE', status }, ...id };
        case 'ABORTED':
          return { outcome: { kind: 'NO_RESPONSE', cause: 'TIMEOUT' }, ...id };
        case 'STREAM_ERROR':
          return { outcome: { kind: 'NO_RESPONSE', cause: 'RESET' }, ...id };
        case 'OK': {
          const decoded = decodeJsonBody(read.bytes);
          const parsed = decoded.ok ? safeParse(request.schema, decoded.value) : null;
          return parsed?.success === true
            ? {
                outcome: { kind: 'SUCCESS', status, bodyValid: true },
                parsed: { data: parsed.data },
                ...id,
              }
            : { outcome: { kind: 'SUCCESS', status, bodyValid: false }, ...id };
        }
      }
    } finally {
      cancelTimer();
      budget.signal.removeEventListener('abort', onBudgetAbort);
    }
  }

  async function attemptOnce<T>(
    call: GatewayCall,
    request: UpstreamRequest<T>,
    decision: PolicyAllow,
    budget: Budget,
    perCallTimeoutMs: number,
    attempt: number,
  ): Promise<Attempt<T>> {
    const started = nowMs(clock);
    const key = breakerKey(call.ctx.tenantId, request.product);
    const { tenantId, correlationId } = call.ctx;

    /** Maps the outcome, reports the attempt and returns the breaker's lesson with the result. */
    const conclude = (sent: Sent<T>): { attempt: Attempt<T>; breaker: BreakerOutcome } => {
      const mapping = mapUpstream(sent.outcome, { kind: request.kind, as: decision.as });
      const requestId =
        sent.upstreamRequestId === undefined ? {} : { upstreamRequestId: sent.upstreamRequestId };
      emit(hooks.onRequest, {
        event: REQUEST_EVENT,
        tenantId,
        correlationId,
        product: request.product,
        operation: request.operation,
        operationClass: call.operationClass,
        as: decision.as,
        transport: transport.kind,
        attempt,
        outcome: mapping.ok ? 'ok' : mapping.code,
        row: mapping.row,
        ...('status' in sent.outcome ? { httpStatus: sent.outcome.status } : {}),
        health: mapping.health,
        durationMs: nowMs(clock) - started,
        ...requestId,
        ...(decision.onBehalfOf === undefined ? {} : { onBehalfOf: decision.onBehalfOf }),
      });
      if (!mapping.ok) {
        return { attempt: { ok: false, failure: mapping, ...requestId }, breaker: mapping.breaker };
      }
      // `send` returns a valid-body outcome only together with the parsed value.
      if (sent.parsed === undefined) throw new GatewayError('INTERNAL_ERROR');
      return { attempt: { ok: true, value: sent.parsed.data }, breaker: mapping.breaker };
    };
    const notSent = (cause: 'DEADLINE' | 'BREAKER_OPEN'): Attempt<T> =>
      conclude({ outcome: { kind: 'NOT_SENT', cause } }).attempt;
    const localRefusal = (retryAfterMs?: number): Attempt<T> => {
      emit(hooks.onRateLimited, { tenantId, product: request.product, source: 'local' });
      const hint = retryAfterMs === undefined ? {} : { retryAfterMs };
      return conclude({ outcome: { kind: 'NOT_SENT', cause: 'LOCAL_RATE_LIMIT', ...hint } })
        .attempt;
    };

    if (budget.remainingMs() <= 0) return notSent('DEADLINE');

    const reservation = limiter.reserve(key, budget.remainingMs());
    if (!reservation.granted) return localRefusal(reservation.retryAfterMs);
    if (reservation.waitMs > 0 && !(await sleep(scheduler, reservation.waitMs, budget.signal))) {
      reservation.refund();
      return notSent('DEADLINE');
    }

    const release = await concurrency.acquire(budget.signal);
    if (release === null) return localRefusal();
    try {
      const permit = breaker.tryAcquire(key);
      if (permit === null) return notSent('BREAKER_OPEN');
      let learned: BreakerOutcome = 'NEUTRAL';
      try {
        const concluded = conclude(await send(call, request, budget, perCallTimeoutMs));
        learned = concluded.breaker;
        return concluded.attempt;
      } finally {
        permit.record(learned);
      }
    } finally {
      release();
    }
  }

  async function execute<T>(
    call: GatewayCall,
    request: UpstreamRequest<T>,
  ): Promise<GatewayResult<T>> {
    // Sample workspaces never reach Atlassian: their ports are fixtures (judge path A2).
    if (call.ctx.workspace !== 'LIVE') throw new SampleWorkspaceCallError();
    const started = nowMs(clock);
    const decision = await authorizeCall(call, options.policyFacts, hooks);
    enforceContentAccess(call, decision, request.access ?? 'METADATA', hooks);
    if (!isSafeRelativePath(request.path)) throw new GatewayError('INTERNAL_ERROR');

    const profile = callProfile(call.ctx);
    const timing = profile === 'INTERACTIVE' ? config.interactive : config.job;
    const requested =
      call.deadlineAt === undefined ? Number.POSITIVE_INFINITY : Date.parse(call.deadlineAt);
    const deadlineMs = Math.min(
      started + timing.budgetMs,
      Number.isNaN(requested) ? Number.POSITIVE_INFINITY : requested,
    );
    const budget = startBudget(deadlineMs);
    try {
      for (let attempt = 0; ; attempt += 1) {
        const result = await attemptOnce(
          call,
          request,
          decision,
          budget,
          timing.perCallTimeoutMs,
          attempt,
        );
        if (result.ok) {
          const finished = nowMs(clock);
          return {
            value: result.value,
            meta: {
              retrievedAt: clock.now(),
              principalUsed: decision.as,
              transport: transport.kind,
              durationMs: finished - started,
              accessContext: decision.accessContext,
            },
          };
        }
        const { failure } = result;
        const fail = (): GatewayError =>
          upstreamError(
            failure,
            result.upstreamRequestId === undefined
              ? {}
              : { upstreamRequestId: result.upstreamRequestId },
          );
        const interactive = config.interactive;
        const mayRetry =
          profile === 'INTERACTIVE' &&
          request.kind === 'READ' &&
          failure.inlineRetry &&
          attempt < interactive.maxRetries;
        if (!mayRetry) throw fail();
        const delay = fullJitterDelay(attempt, random, interactive.backoff, failure.retryAfterMs);
        if (delay > interactive.maxInlineDelayMs || delay >= budget.remainingMs()) throw fail();
        if (!(await sleep(scheduler, delay, budget.signal))) throw fail();
      }
    } finally {
      budget.dispose();
    }
  }

  return { execute, limiter, breaker, concurrency, transportKind: transport.kind };
}
