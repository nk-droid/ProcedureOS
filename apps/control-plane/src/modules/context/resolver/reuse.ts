import type { ContextSnapshot, CssId, Instant, TenantId, Tx } from '@procedureos/contracts';
import { isReusable } from '../domain/freshness.js';
import type { ReuseKey } from '../domain/freshness.js';
import { changedFieldPaths, snapshotHash } from '../domain/snapshot-hash.js';
import type { BuiltSnapshot } from '../domain/snapshot-builder.js';
import { findReusableSnapshot } from '../infra/snapshot-repository.js';
import type { StoredSnapshot } from '../infra/snapshot-repository.js';

/**
 * Snapshot reuse (S05-DR-111; design §4.4 item 5). A fresh CHECKPOINT snapshot of the same
 * contract hash, scope hash, checkpoint, account and access context is copied into a new row
 * with `reusedFromSnapshotId`; the evaluation time is the request's and the hash is recomputed.
 * Background, preview, discovery and sandbox snapshots are never reused; `forceRefresh` skips it.
 */

export type ReuseRequest = ReuseKey & { readonly forceRefresh?: boolean };

export async function findReusable(
  tx: Tx,
  tenantId: TenantId,
  request: ReuseRequest,
  now: Instant,
): Promise<StoredSnapshot | null> {
  if (request.forceRefresh === true) return null;
  const candidate = await findReusableSnapshot(tx, tenantId, request, now);
  if (candidate === null) return null;
  const s = candidate.snapshot;
  const reusable = isReusable(
    {
      purpose: s.purpose,
      sandbox: s.sandbox,
      freshUntil: s.evaluation.freshUntil,
      contractId: s.contract.id,
      contractHash: s.contract.hash,
      scopeHash: s.scope.hash,
      checkpoint: s.checkpoint ?? '',
      principalRef: s.evaluation.principalRef,
      accessContext: s.evaluation.accessContext,
    },
    request,
    now,
  );
  return reusable ? candidate : null;
}

/** The copy of a reused snapshot for a new request. */
export function reuseSnapshot(
  source: StoredSnapshot,
  request: {
    readonly id: CssId;
    readonly evaluationTime: Instant;
    readonly runId?: ContextSnapshot['runId'];
    readonly previous: { readonly id: CssId; readonly facts: ContextSnapshot['facts'] } | null;
    readonly correlationId: string;
    readonly createdAt: Instant;
  },
): BuiltSnapshot {
  const omitted = new Set(['runId', 'previousSnapshotId', 'hash']);
  const rest = Object.fromEntries(
    Object.entries(source.snapshot).filter(([key]) => !omitted.has(key)),
  ) as Omit<ContextSnapshot, 'runId' | 'previousSnapshotId' | 'hash'>;
  const unhashed = {
    ...rest,
    id: request.id,
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    evaluation: { ...rest.evaluation, evaluationTime: request.evaluationTime },
    ...(request.previous === null ? {} : { previousSnapshotId: request.previous.id }),
    changedFields: changedFieldPaths(request.previous, { id: request.id, facts: rest.facts }),
    reusedFromSnapshotId: source.snapshot.id,
  };
  const observed = Object.fromEntries(source.sources.map((s) => [s.sourceKey, s.observed]));
  return {
    snapshot: { ...unhashed, hash: snapshotHash(unhashed, observed) },
    sources: source.sources,
    contractVersion: source.contractVersion,
    correlationId: request.correlationId,
    discoverySnapshotIds: source.discoverySnapshotIds,
    createdAt: request.createdAt,
  };
}
