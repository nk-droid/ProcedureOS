import type {
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { Logger } from 'pino';
import type { CorrelationId } from '@procedureos/contracts';
import type { BuiltContext } from '../fit/context-builder.js';
import type { TokenVault } from '../fit/token-vault.js';
import type { FitDerivedContext } from '../fit/types.js';

export type BusRouteKind = 'cmd' | 'query';

export type KernelServer = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  Logger
>;

declare module 'fastify' {
  interface FastifyRequest {
    correlationId: CorrelationId;
    fit: FitDerivedContext | null;
    built: BuiltContext | null;
    /** Tokens taken out of the headers in `onRequest`; cleared when the response ends. */
    forwardedTokens: TokenVault | null;
    deadline: AbortController;
  }
  interface FastifyContextConfig {
    kind?: BusRouteKind | 'events' | 'health' | 'agent';
    deadlineMs?: number;
  }
}
