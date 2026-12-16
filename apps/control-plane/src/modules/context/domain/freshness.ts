import type { AccessContext, Instant, SnapshotPurpose } from '@procedureos/contracts';

/**
 * Freshness and snapshot eligibility (S05-DR-110 – -112, -122; design §4.4 item 7 and the
 * eligibility table in §5.1). Intervals are half-open: a snapshot is fresh strictly before its
 * `freshUntil`.
 */

/** Per source: `checkedAt + maxAgeSeconds` (S05-DR-110). */
export function sourceFreshUntil(checkedAt: Instant, maxAgeSeconds: number): Instant {
  return new Date(Date.parse(checkedAt) + maxAgeSeconds * 1000).toISOString() as Instant;
}

/** Per snapshot: the earliest `freshUntil` of the required sources; `null` if one has none. */
export function snapshotFreshUntil(
  sources: readonly { readonly role: string; readonly freshUntil?: Instant | undefined }[],
): Instant | null {
  const required = sources.filter((s) => s.role === 'REQUIRED');
  if (required.length === 0) return null;
  let earliest: Instant | null = null;
  for (const s of required) {
    if (s.freshUntil === undefined) return null;
    if (earliest === null || Date.parse(s.freshUntil) < Date.parse(earliest))
      earliest = s.freshUntil;
  }
  return earliest;
}

export type EligibilityInput = {
  readonly purpose: SnapshotPurpose;
  readonly accessContext: AccessContext;
  readonly sandbox: boolean;
  readonly freshUntil: Instant | null;
};

export type Eligibility =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: 'PRECONDITION_FAILED';
      readonly detail: 'SNAPSHOT_NOT_ELIGIBLE';
    }
  | { readonly ok: false; readonly code: 'CONTEXT_STALE'; readonly remediation: 'REFRESH' };

/**
 * Whether a snapshot may back a controlled action at `at` (`assertFresh`). CHECKPOINT and
 * ON_DEMAND snapshots evaluated as the invoking user qualify; SANDBOX ones only in the sandbox
 * runtime; background, preview and discovery snapshots never do (S05-DR-122).
 */
export function freshnessEligibility(
  snapshot: EligibilityInput,
  at: Instant,
  options: { readonly sandboxRuntime?: boolean } = {},
): Eligibility {
  const sandbox =
    options.sandboxRuntime === true &&
    snapshot.sandbox &&
    snapshot.accessContext === 'SANDBOX_USER' &&
    (snapshot.purpose === 'SANDBOX' || snapshot.purpose === 'CHECKPOINT');
  const live =
    !snapshot.sandbox &&
    snapshot.accessContext === 'INVOKING_USER' &&
    (snapshot.purpose === 'CHECKPOINT' || snapshot.purpose === 'ON_DEMAND');
  if (!sandbox && !live) {
    return { ok: false, code: 'PRECONDITION_FAILED', detail: 'SNAPSHOT_NOT_ELIGIBLE' };
  }
  if (snapshot.freshUntil === null || Date.parse(at) >= Date.parse(snapshot.freshUntil)) {
    return { ok: false, code: 'CONTEXT_STALE', remediation: 'REFRESH' };
  }
  return { ok: true };
}

/** What a reuse candidate must share with the request (S05-DR-111). */
export type ReuseKey = {
  readonly contractId: string;
  readonly contractHash: string;
  readonly scopeHash: string;
  readonly checkpoint: string;
  readonly principalRef: string;
  readonly accessContext: AccessContext;
};

/**
 * Whether a stored snapshot may be reused: a CHECKPOINT snapshot with the same contract hash,
 * scope hash, checkpoint, account and access context, fresh at `now`, never on `forceRefresh`.
 */
export function isReusable(
  candidate: ReuseKey & {
    readonly purpose: SnapshotPurpose;
    readonly sandbox: boolean;
    readonly freshUntil: Instant | null;
  },
  request: ReuseKey & { readonly forceRefresh?: boolean },
  now: Instant,
): boolean {
  return (
    request.forceRefresh !== true &&
    candidate.purpose === 'CHECKPOINT' &&
    !candidate.sandbox &&
    candidate.contractId === request.contractId &&
    candidate.contractHash === request.contractHash &&
    candidate.scopeHash === request.scopeHash &&
    candidate.checkpoint === request.checkpoint &&
    candidate.principalRef === request.principalRef &&
    candidate.accessContext === request.accessContext &&
    candidate.freshUntil !== null &&
    Date.parse(now) < Date.parse(candidate.freshUntil)
  );
}
