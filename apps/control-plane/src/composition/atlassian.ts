import { AsyncLocalStorage } from 'node:async_hooks';
import {
  RequestTokenScope,
  TokenLeaseStore,
  createForgeRemoteTransport,
  createGatewayCore,
  createJiraClient,
  createTokenProvider,
} from '@procedureos/atlassian-gateway';
import type {
  FetchLike,
  ForgeTokenProvider,
  GatewayCall,
  GatewayCore,
  GatewayHooks,
  GatewayMode,
  JiraClient,
  RequestTokenSource,
  TokenProvider,
} from '@procedureos/atlassian-gateway';
import type { Clock, TrustedContext } from '@procedureos/contracts';
import type { Logger } from 'pino';
import type { BuiltContext } from '../kernel/fit/context-builder.js';
import type { GatewayTokenReader, TokenKind } from '../kernel/fit/token-vault.js';
import type { RouteDispatcher } from '../kernel/http/dispatch.js';

const VAULT_KIND: Readonly<Record<GatewayMode, TokenKind>> = { USER: 'user', APP: 'app' };

/**
 * The gateway's view of one request's tokens (S15 design §5.4): values come from the kernel vault
 * at send time, so a vault cleared when the response ends yields nothing.
 */
export function requestTokenSource(
  built: BuiltContext,
  read: GatewayTokenReader,
): RequestTokenSource {
  const { tokens, context } = built;
  return {
    cloudId: context.cloudId,
    receivedAt: context.receivedAt,
    read: (as) => read(tokens, VAULT_KIND[as]),
  };
}

/** Forge Remote token plumbing for the `api` role (D-10 transport (b), T15-006). */
export type AtlassianTokens = {
  readonly scope: RequestTokenScope;
  /** API-role memory only; cleared on shutdown. */
  readonly leases: TokenLeaseStore;
  readonly provider: ForgeTokenProvider;
  /** The trusted context of the request being dispatched; `undefined` outside one. */
  readonly currentContext: () => TrustedContext | undefined;
  /** Runs every dispatch inside its request's token scope. */
  readonly scoped: (dispatcher: RouteDispatcher) => RouteDispatcher;
  /**
   * Runs `fn` with `ctx` as the current context and no forwarded token: internal dispatches as
   * another principal (the sample loader's personas) whose ports read the request context.
   */
  readonly runWithin: <T>(ctx: TrustedContext, fn: () => Promise<T>) => Promise<T>;
};

/** `read` is the vault reader the composition root claimed (`claimGatewayTokenReader`). */
export function composeAtlassianTokens(deps: {
  readonly clock: Clock;
  readonly read: GatewayTokenReader;
}): AtlassianTokens {
  const scope = new RequestTokenScope();
  const leases = new TokenLeaseStore(deps.clock);
  const provider = createTokenProvider({ scope, leases, clock: deps.clock });
  const contexts = new AsyncLocalStorage<TrustedContext>();
  return {
    scope,
    leases,
    provider,
    currentContext: () => contexts.getStore(),
    runWithin: (ctx, fn) =>
      scope.run({ cloudId: ctx.cloudId, receivedAt: ctx.receivedAt, read: () => null }, () =>
        contexts.run(ctx, fn),
      ),
    scoped: (dispatcher) => ({
      describe: (name) => dispatcher.describe(name),
      dispatch: (input) =>
        scope.run(requestTokenSource(input.built, deps.read), () =>
          input.built.bound
            ? contexts.run(input.built.context, () => dispatcher.dispatch(input))
            : dispatcher.dispatch(input),
        ),
    }),
  };
}

/**
 * The process's one S15 gateway core over the Forge Remote transport (D-10 transport (b)): every
 * client shares it, so the rate limiter, breaker and concurrency cap cover every call.
 */
export function composeGatewayCore(deps: {
  readonly clock: Clock;
  readonly tokens: TokenProvider;
  /** Injected by tests; production uses `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  readonly hooks?: GatewayHooks;
}): GatewayCore {
  return createGatewayCore({
    transport: createForgeRemoteTransport({
      fetch: deps.fetch ?? globalThis.fetch,
      tokens: deps.tokens,
      clock: deps.clock,
    }),
    clock: deps.clock,
    ...(deps.hooks === undefined ? {} : { hooks: deps.hooks }),
  });
}

/**
 * The gateway's signals as log lines (S15 design §11). Signals carry labels and IDs only, never
 * tokens, URLs or bodies, so they are logged as they are. A failed upstream call, a denied call,
 * a rate limit and a breaker transition are warnings: without them a caller that fails closed
 * (an issue that reads as not visible) leaves no trace of why.
 */
export function gatewayLogHooks(logger: Pick<Logger, 'info' | 'warn'>): GatewayHooks {
  return {
    onRequest: (signal) => {
      const log = signal.outcome === 'ok' ? logger.info.bind(logger) : logger.warn.bind(logger);
      log(
        {
          tenantId: signal.tenantId,
          correlationId: signal.correlationId,
          product: signal.product,
          operation: signal.operation,
          operationClass: signal.operationClass,
          gatewayMode: signal.as,
          attempt: signal.attempt,
          result: signal.outcome,
          upstreamRow: signal.row,
          health: signal.health,
          durationMs: signal.durationMs,
          ...(signal.httpStatus === undefined ? {} : { httpStatus: signal.httpStatus }),
        },
        'gateway.request',
      );
    },
    onPolicyViolation: (signal) => {
      logger.warn(
        {
          tenantId: signal.tenantId,
          correlationId: signal.correlationId,
          surface: signal.surface,
          principalType: signal.principalType,
          operationClass: signal.operationClass,
          gatewayMode: signal.as,
          reason: signal.reason,
          code: signal.code,
        },
        'gateway.policy_violation',
      );
    },
    onRateLimited: (signal) => {
      logger.warn(
        { tenantId: signal.tenantId, product: signal.product, reason: signal.source },
        'gateway.rate_limited',
      );
    },
    onBreakerTransition: (signal) => {
      logger.warn({ ...signal }, 'gateway.breaker_transition');
    },
  };
}

/**
 * The S15 gateway's Jira client over the process's gateway core (its own core when none is
 * given). No policy-facts provider is bound yet, so fact-gated operation classes deny; the
 * identity lookups the directory makes need none.
 */
export function composeJiraClients(deps: {
  readonly clock: Clock;
  readonly tokens: TokenProvider;
  /** Injected by tests; production uses `globalThis.fetch`. */
  readonly fetch?: FetchLike;
  readonly core?: GatewayCore;
}): (call: GatewayCall) => JiraClient {
  const core = deps.core ?? composeGatewayCore(deps);
  return (call) => createJiraClient({ core, clock: deps.clock }, call);
}
