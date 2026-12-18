import net from 'node:net';
import type { Instant, PrefixedId, TenantId, TrustedContext, Tx } from '@procedureos/contracts';
import type { IdPrefix } from '@procedureos/contracts';

/**
 * Shared harness for the runtime port contract suites (T10-015, design §4.5). S10 defines the ports
 * it consumes; providers (S11 human work, S12 evidence, S13 qualification, S14 holds) run these
 * suites against their implementations, and S10's own tests run them against the in-memory stubs in
 * `../stubs`. A case throws on a violation, so Vitest and `tools/contract-check` both run them.
 *
 * Every suite has a `no-network-io` case: ports are called inside S10's transaction and must
 * complete with database access through the given `tx` only (design §11).
 */

/** One case: runs against a fresh target. */
export type PortContractCase<T> = {
  readonly id: string;
  run(target: T): Promise<void>;
};

/** Builds a fresh target per case; `close` runs after the case. */
export type PortTargetFactory<T> = () => Promise<T & { readonly close?: () => Promise<void> }>;
type Closable = { readonly close?: () => Promise<void> };

/** The outcome of one case, in the shape `tools/contract-check` reports. */
export type PortCaseResult = {
  readonly id: string;
  readonly status: 'PASSED' | 'FAILED';
  readonly reason?: string;
};

/** Runs `cases` one after another, each on a fresh target. */
export async function runPortContract<T>(
  cases: readonly PortContractCase<T>[],
  factory: PortTargetFactory<T>,
): Promise<PortCaseResult[]> {
  const results: PortCaseResult[] = [];
  for (const kase of cases) {
    let closable: Closable | undefined;
    try {
      const target = await factory();
      closable = target;
      await kase.run(target);
      results.push({ id: kase.id, status: 'PASSED' });
    } catch (error) {
      results.push({ id: kase.id, status: 'FAILED', reason: describe(error) });
    } finally {
      await closable?.close?.();
    }
  }
  return results;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Throws `message` unless `condition` holds. */
export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** Throws unless `actual` and `expected` are equal as JSON. */
export function checkEqual(actual: unknown, expected: unknown, what: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
}

export class NetworkIoError extends Error {
  constructor(readonly calls: readonly string[]) {
    super(`network I/O inside the transaction: ${calls.join(', ')}`);
    this.name = 'NetworkIoError';
  }
}

/**
 * Runs `fn` with `fetch` and new socket connections trapped; throws {@link NetworkIoError} if `fn`
 * attempted either. An already-open database connection (the transaction's) is not a new one.
 */
export async function assertNoNetworkIo<R>(fn: () => Promise<R>): Promise<R> {
  const calls: string[] = [];
  const trapped = (what: string) => {
    calls.push(what);
    return new NetworkIoError([what]);
  };
  const originalFetch = globalThis.fetch;
  const socket = net.Socket.prototype as { connect: (...args: unknown[]) => unknown };
  const originalConnect = socket.connect;
  globalThis.fetch = (input) =>
    Promise.reject(trapped(`fetch ${input instanceof Request ? input.url : String(input)}`));
  socket.connect = () => {
    throw trapped('socket connect');
  };
  let result: R;
  try {
    result = await fn();
  } finally {
    globalThis.fetch = originalFetch;
    socket.connect = originalConnect;
  }
  if (calls.length > 0) throw new NetworkIoError(calls);
  return result;
}

// ---------------------------------------------------------------------------------------------
// Fixed test values
// ---------------------------------------------------------------------------------------------

/** A well-formed ID with a fixed time part; `n` distinguishes IDs of one prefix. */
export function testId<P extends IdPrefix>(prefix: P, n: number): PrefixedId<P> {
  return `${prefix}_01JF${String(n).padStart(22, '0')}` as PrefixedId<P>;
}

const BASE_MS = Date.parse('2026-12-10T12:00:00.000Z');

/** The suites' evaluation time, shifted by `offsetSeconds`. */
export function at(offsetSeconds = 0): Instant {
  return new Date(BASE_MS + offsetSeconds * 1000).toISOString() as Instant;
}

export const TENANT_ID = 'tnt_01JF0000000000000000000001' as TenantId;
export const PROCEDURE_ID = testId('prc', 1);
export const VERSION_ID = testId('pv', 1);
export const RUN_ID = testId('run', 1);

/** A trusted `USER` context for `accountId`. */
export function contextFor(accountId: string): TrustedContext {
  return {
    tenantId: TENANT_ID,
    workspace: 'LIVE',
    installationId: 'installation-0001',
    cloudId: 'cloud-0001',
    environment: 'development',
    principal: { type: 'USER', accountId },
    surface: 'UI_GLOBAL_PAGE',
    tokens: { user: true, app: true },
    correlationId: 'cor_01JF0000000000000000000002',
    locale: 'en-US',
    timezone: 'UTC',
    receivedAt: at(),
  };
}

/** An opaque transaction for targets that need none (stubs). */
export function opaqueTx(): Tx {
  return Object.freeze({}) as unknown as Tx;
}
