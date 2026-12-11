import type { Instant, QualificationDisposition } from '@procedureos/contracts';
import { isRegionSettled } from '../state/regionState.js';
import type { RegionState } from '../state/regionState.js';
import { STATUS_TONES } from '../tokens/statusTones.js';
import type { StatusToneSpec, Tone } from '../tokens/statusTones.js';
import type { OperationalHoldView, QualificationStatusView } from '../views/qualification.js';

/** `neutral-pending`: a region the gate depends on has not loaded, so no verdict is shown. */
export type DispositionTone = Tone | 'neutral-pending';

/** Regions the success gate depends on (design §5.7.3). */
export type DispositionGateRegions = {
  readonly qualification: RegionState;
  readonly holds: RegionState;
  readonly external: RegionState;
};

export type DispositionToneInput = {
  readonly status: QualificationStatusView | null;
  readonly regions: DispositionGateRegions;
  readonly activeHolds: readonly OperationalHoldView[];
  readonly now: Instant;
  /** Days before `validUntil` at which a qualification turns to warning (default 30). */
  readonly warningWindowDays?: number;
};

export const DEFAULT_WARNING_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/** Tone per disposition before the gate; `QUALIFIED` is decided by the predicate below. */
const DISPOSITION_TONES: Readonly<Record<QualificationDisposition, DispositionTone | 'GATED'>> = {
  PENDING: 'neutral',
  QUALIFIED: 'GATED',
  QUALIFIED_WITH_RESTRICTIONS: 'warning',
  ON_HOLD: 'danger',
  SUSPENDED: 'danger',
  EXPIRED: 'danger',
  REVOKED: 'danger',
};

/** Whole days from `now` until `until`, rounded up; `null` if either instant is unparseable. */
export function daysUntil(until: Instant, now: Instant): number | null {
  const ms = Date.parse(until) - Date.parse(now);
  return Number.isFinite(ms) ? Math.ceil(ms / DAY_MS) : null;
}

/**
 * Presentation gating for a qualification disposition (S17-DR-032, design §5.7.3). Success only
 * when every region loaded and the qualification is `QUALIFIED` with no restrictions, holds or
 * open findings, internal or acknowledged external authority, and validity outside the warning
 * window. Anything not provably success falls to a safer tone.
 */
export function selectDispositionTone(input: DispositionToneInput): DispositionTone {
  const { status, regions } = input;
  if (
    status === null ||
    !isRegionSettled(regions.qualification) ||
    !isRegionSettled(regions.holds) ||
    !isRegionSettled(regions.external)
  ) {
    return 'neutral-pending';
  }
  const table: Readonly<Record<string, DispositionTone | 'GATED'>> = DISPOSITION_TONES;
  const base = Object.hasOwn(table, status.disposition) ? table[status.disposition] : undefined;
  if (base === undefined) return 'neutral';
  if (base !== 'GATED') return base;

  if (
    status.restrictions.length > 0 ||
    input.activeHolds.length > 0 ||
    status.openFindings.length > 0
  ) {
    return 'warning';
  }
  if (status.authority !== 'INTERNAL_RECORD' && status.external?.status !== 'ACKNOWLEDGED') {
    return 'warning';
  }
  if (status.validUntil !== undefined) {
    const days = daysUntil(status.validUntil, input.now);
    const window = input.warningWindowDays ?? DEFAULT_WARNING_WINDOW_DAYS;
    if (days === null || days <= window) return 'warning';
  }
  return 'success';
}

/** Badge tone and glyph for a gated disposition. */
export function dispositionBadgeSpec(tone: DispositionTone, disposition: string): StatusToneSpec {
  if (tone === 'neutral-pending') return { tone: 'neutral', icon: 'pending' };
  if (tone === 'success') return { tone: 'success', icon: 'success' };
  const table: Readonly<Record<string, StatusToneSpec>> = STATUS_TONES.disposition;
  const known = Object.hasOwn(table, disposition) ? table[disposition] : undefined;
  return { tone, icon: known?.icon ?? 'unknown' };
}
