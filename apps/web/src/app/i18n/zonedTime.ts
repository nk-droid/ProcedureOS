import { formatInstant } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';

/*
 * Wall-clock input in the effective timezone (design §5.7.5). A `datetime-local` control has no
 * zone; the user means the time in the zone every other time on the page is shown in, so the
 * value is read in that zone and sent as a UTC instant.
 */

/** A `datetime-local` value: `YYYY-MM-DDTHH:mm`, optionally with seconds. */
const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** How far `timeZone` is ahead of UTC at `epochMs`, in milliseconds. */
export function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const fields = new Map(formatter.formatToParts(epochMs).map((part) => [part.type, part.value]));
  const field = (type: Intl.DateTimeFormatPartTypes): number => Number(fields.get(type));
  const wall = Date.UTC(
    field('year'),
    field('month') - 1,
    field('day'),
    field('hour'),
    field('minute'),
    field('second'),
  );
  const wholeSecond = epochMs - (((epochMs % 1000) + 1000) % 1000);
  return wall - wholeSecond;
}

/**
 * The instant a `datetime-local` value names in `timeZone`; `null` when the value is not a
 * calendar date and time or the zone is unknown. A time a clock change repeats is the earlier
 * instant; one it skips is read with the offset in force after the change.
 */
export function wallTimeToInstant(value: string, timeZone: string): Instant | null {
  const match = WALL_TIME.exec(value);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part: string | undefined) => Number(part ?? '0'));
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return null;
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wall);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  try {
    // The offset at the wall time read as UTC is close; a second pass settles clock changes.
    const first = wall - zoneOffsetMs(wall, timeZone);
    return formatInstant(new Date(wall - zoneOffsetMs(first, timeZone)));
  } catch {
    return null;
  }
}

/** The zone a form's wall-clock times are read in: the page's, else the browser's. */
export function inputTimeZone(pageTimeZone: string | undefined): string {
  return pageTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}
