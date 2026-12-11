import type { Instant } from '@procedureos/contracts';
import type { IntlShape } from 'react-intl';
import type { UiKitMessageKey } from './messages.en.js';
import { formatUiKitMessage } from './useUiKitText.js';

const DURATION_UNITS: readonly (readonly [UiKitMessageKey, number])[] = [
  ['pos.time.duration.days', 86_400],
  ['pos.time.duration.hours', 3_600],
  ['pos.time.duration.minutes', 60],
];

/**
 * A tolerance in whole seconds as text in the largest unit that divides it ("900" → "15
 * minutes"). Returns `null` for a value that is not a positive whole number of seconds.
 */
export function formatDuration(intl: IntlShape, seconds: number): string | null {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return null;
  for (const [key, size] of DURATION_UNITS) {
    if (seconds % size === 0) return formatUiKitMessage(intl, key, { count: seconds / size });
  }
  return formatUiKitMessage(intl, 'pos.time.duration.seconds', { count: seconds });
}

export type RelativeUnit = 'second' | 'minute' | 'hour' | 'day';
export type RelativeParts = { readonly value: number; readonly unit: RelativeUnit };

/**
 * How long ago `from` was, in the largest whole unit, as a non-positive value for
 * `Intl.RelativeTimeFormat`. A `from` after `now` (clock skew) reads as now; unreadable
 * instants return `null`.
 */
export function relativeParts(from: Instant, now: Instant): RelativeParts | null {
  const elapsedMs = Date.parse(now) - Date.parse(from);
  if (!Number.isFinite(elapsedMs)) return null;
  const elapsed = Math.max(0, Math.floor(elapsedMs / 1000));
  if (elapsed < 60) return { value: 0 - elapsed, unit: 'second' };
  if (elapsed < 3_600) return { value: 0 - Math.floor(elapsed / 60), unit: 'minute' };
  if (elapsed < 86_400) return { value: 0 - Math.floor(elapsed / 3_600), unit: 'hour' };
  return { value: 0 - Math.floor(elapsed / 86_400), unit: 'day' };
}

/** "5 minutes ago", "yesterday", "now"; `null` when either instant is unreadable. */
export function formatRelative(intl: IntlShape, from: Instant, now: Instant): string | null {
  const parts = relativeParts(from, now);
  return parts === null
    ? null
    : intl.formatRelativeTime(parts.value, parts.unit, { numeric: 'auto' });
}
