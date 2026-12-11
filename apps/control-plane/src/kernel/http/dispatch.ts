import type { CorrelationId } from '@procedureos/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { BuiltContext } from '../fit/context-builder.js';

/** What the HTTP layer must know about a command or query before reading the body. */
export type RouteFacts = {
  readonly tenantBinding: 'REQUIRED' | 'OPTIONAL';
  /** Body limit in bytes; defaults per route kind. */
  readonly maxBodyBytes?: number;
};

export type DispatchInput = {
  readonly name: string;
  readonly built: BuiltContext;
  /** Parsed by the body guard; not yet validated. */
  readonly body: unknown;
  readonly correlationId: CorrelationId;
  /** Aborted at the request deadline. */
  readonly signal: AbortSignal;
  readonly log: FastifyBaseLogger;
};

export type HttpResult = {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
};

/**
 * The boundary between HTTP and a bus (S02 design §4.1). The command and query buses implement it
 * (T02-016, T02-020); until then the control plane provides interim dispatchers.
 */
export interface RouteDispatcher {
  /** `undefined` for an unregistered name; the route then answers `NOT_FOUND` after S1. */
  describe(name: string): RouteFacts | undefined;
  dispatch(input: DispatchInput): Promise<HttpResult>;
}

/** No registered names: every request is authenticated and then answered `NOT_FOUND`. */
export const NO_ROUTES: RouteDispatcher = {
  describe: () => undefined,
  dispatch: () => Promise.reject(new Error('NO_ROUTES has nothing to dispatch')),
};
