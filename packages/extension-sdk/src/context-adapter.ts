import type {
  AdapterCapabilities,
  AdapterContext,
  AdapterQuery,
  AdapterResult,
  ContextAdapterKind,
  ContextVersionedRef,
} from '@procedureos/contracts';

/**
 * The context adapter contract (IF-16 semantics; S05-DR-060 – DR-063). An adapter reads one kind
 * of external context for the Context Engine. The engine owns coverage, gating and snapshots; an
 * adapter only reports what it read and how completely.
 *
 * Rules every adapter follows:
 *
 * - **Kinds (S05-DR-060).** A `DISCOVERY` adapter (e.g. Teamwork Graph) only proposes candidates
 *   and never asserts completeness: its results always carry `assertedComplete = false`, and its
 *   capabilities declare `supportsCompletenessAssertion = false`. An `AUTHORITATIVE` adapter may
 *   assert completeness only when it declares `supportsCompletenessAssertion = true` and the
 *   read was complete: every page fetched, nothing truncated, pagination consistent and access
 *   not limited (S05-DR-072, -074, -075).
 * - **Deadlines (S05-DR-061).** A call ends by `ctx.deadline` ({@link ADAPTER_CALL_DEADLINE_MS}
 *   per call, {@link RESOLUTION_DEADLINE_MS} per resolution). Retryable failures (429, 5xx,
 *   timeouts) are retried at most {@link MAX_ADAPTER_RETRIES} times within the deadline, honoring
 *   `retryAfter`. When the deadline runs out the outcome is `PARTIAL` with
 *   `truncationReason = 'DEADLINE'`, or `UNAVAILABLE` when nothing was read.
 * - **Read-only (S05-DR-062).** An adapter never writes ProcedureOS or Atlassian state. It reads
 *   as the principal in `ctx` (D-11) and never widens it. Its result is Zod-validated by the
 *   engine (`AdapterResult`); unknown upstream fields are dropped, never passed through.
 * - **Failures are coverage.** Access denials and outages are reported as outcomes
 *   (`DENIED`, `UNAVAILABLE`, `TIMEOUT`), not thrown: a snapshot with typed unknowns is the correct
 *   result (S05-DR-140). An adapter throws only for programming errors.
 * - **Capabilities (S05-DR-063).** The declaration names the object types, the fact fields the
 *   adapter can supply, the principals and call paths it supports and whether it can assert
 *   completeness. The registry exposes it to the compiler; the engine never asks an adapter for
 *   more than it declared.
 * - **Fixtures.** Adapters that serve recorded data declare `live = false` and are refused for
 *   live checkpoints (`FIXTURE_ADAPTER_IN_LIVE`, S05-DR-014).
 */
export interface ContextAdapter {
  /** `adapter:<key>@<semver>` (S05-DR-049). */
  readonly ref: ContextVersionedRef;
  readonly kind: ContextAdapterKind;
  readonly capabilities: AdapterCapabilities;
  /** One bounded, read-only call; resolves with an outcome rather than throwing. */
  query(ctx: AdapterContext, query: AdapterQuery): Promise<AdapterResult>;
}

/** Deadline of one adapter call (S05-DR-061). */
export const ADAPTER_CALL_DEADLINE_MS = 8_000;
/** Deadline of one whole resolution (S05-DR-061). */
export const RESOLUTION_DEADLINE_MS = 15_000;
/** Retries of a retryable failure within the deadline (S05-DR-061). */
export const MAX_ADAPTER_RETRIES = 2;

/** An adapter's declaration as the registry checks it. */
export type ContextAdapterDeclaration = Pick<ContextAdapter, 'ref' | 'kind' | 'capabilities'>;

/**
 * Problems of a capability declaration (S05-DR-060, -063): a DISCOVERY adapter cannot assert
 * completeness. Empty when the declaration is acceptable.
 */
export function adapterDeclarationProblems(adapter: ContextAdapterDeclaration): string[] {
  const problems: string[] = [];
  if (!adapter.ref.startsWith('adapter:')) problems.push('ref is not an adapter ref');
  if (adapter.kind === 'DISCOVERY' && adapter.capabilities.supportsCompletenessAssertion) {
    problems.push('a DISCOVERY adapter must declare supportsCompletenessAssertion = false');
  }
  return problems;
}

/**
 * Problems of one result against its adapter's declaration (S05-DR-060): completeness asserted by
 * a DISCOVERY adapter, or by an AUTHORITATIVE adapter that cannot assert it, or after an access
 * limit. The engine treats a result with problems as not complete.
 */
export function adapterResultProblems(
  adapter: ContextAdapterDeclaration,
  result: AdapterResult,
): string[] {
  if (!result.completeness.assertedComplete) return [];
  const problems: string[] = [];
  if (adapter.kind === 'DISCOVERY') {
    problems.push('a DISCOVERY adapter asserted completeness');
  } else if (!adapter.capabilities.supportsCompletenessAssertion) {
    problems.push('the adapter does not declare supportsCompletenessAssertion');
  }
  if (!result.completeness.paginationConsistent) {
    problems.push('completeness asserted with inconsistent pagination');
  }
  if (result.access.permissionLimited !== 'NO') {
    problems.push('completeness asserted while access may be limited');
  }
  if (result.outcome !== 'OK')
    problems.push(`completeness asserted with outcome ${result.outcome}`);
  return problems;
}
