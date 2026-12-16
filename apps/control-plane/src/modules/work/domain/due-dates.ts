import { formatInstant } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { HumanPolicyError } from './policy-error.js';

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const MS = { week: 604_800_000, day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000 };

/**
 * `now` plus an ISO-8601 duration of weeks, days, hours, minutes and seconds. Years and months
 * have no fixed length, so they are refused rather than guessed (S11-DR-029).
 */
export function dueAt(now: Instant, duration: string): Instant {
  const match = DURATION.exec(duration);
  if (match === null) throw new HumanPolicyError('DUE_UNSUPPORTED', duration);
  const [, w, d, h, m, s] = match;
  const total =
    Number(w ?? 0) * MS.week +
    Number(d ?? 0) * MS.day +
    Number(h ?? 0) * MS.hour +
    Number(m ?? 0) * MS.minute +
    Number(s ?? 0) * MS.second;
  if (total <= 0) throw new HumanPolicyError('DUE_UNSUPPORTED', duration);
  return formatInstant(new Date(Date.parse(now) + total));
}
