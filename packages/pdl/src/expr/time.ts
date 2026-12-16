/**
 * UTC instants and fixed-length durations (S06-DR-032) without `Date` (S06-DR-033). Instants are
 * epoch milliseconds; canonical text is `YYYY-MM-DDTHH:MM:SS.sssZ`.
 */

const DATETIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const DURATION =
  /^(-)?P(?!$)(?:(\d{1,9})D)?(?:T(?=\d)(?:(\d{1,9})H)?(?:(\d{1,9})M)?(?:(\d{1,12})(?:\.(\d{1,3}))?S)?)?$/;

export const MS_PER_DAY = 86_400_000;

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

/** Days since 1970-01-01 for a proleptic Gregorian date (Hinnant's algorithm). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

function civilFromDays(days: number): [number, number, number] {
  const z = days + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (month <= 2 ? 1 : 0), month, day];
}

/**
 * Parses an RFC 3339 time with `Z` or an explicit offset into epoch milliseconds; sub-millisecond
 * digits are truncated. No offset, leap seconds (`:60`) and impossible dates are rejected.
 */
export function parseDatetime(text: string): number | null {
  const match = DATETIME.exec(text);
  if (match === null) return null;
  const [, y, mo, d, h, mi, s, fraction = '', zone = 'Z'] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (zone !== 'Z') {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offset = (zone.startsWith('-') ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  const ms = Number(fraction.padEnd(3, '0').slice(0, 3));
  return (
    daysFromCivil(year, month, day) * MS_PER_DAY +
    ((hour * 60 + minute) * 60 + second) * 1000 +
    ms -
    offset
  );
}

const pad = (value: number, width: number) => String(value).padStart(width, '0');

/** Canonical UTC text of epoch milliseconds. */
export function formatDatetime(epochMs: number): string {
  const days = Math.floor(epochMs / MS_PER_DAY);
  const rest = epochMs - days * MS_PER_DAY;
  const [year, month, day] = civilFromDays(days);
  const hour = Math.floor(rest / 3_600_000);
  const minute = Math.floor((rest % 3_600_000) / 60_000);
  const second = Math.floor((rest % 60_000) / 1000);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}T${pad(hour, 2)}:${pad(minute, 2)}:${pad(second, 2)}.${pad(rest % 1000, 3)}Z`;
}

/** Parses `PnDTnHnMnS` (no years, months or weeks) into milliseconds. */
export function parseDuration(text: string): number | null {
  const match = DURATION.exec(text);
  if (match === null) return null;
  const [, sign, d = '0', h = '0', m = '0', s = '0', fraction = ''] = match;
  const ms =
    ((Number(d) * 24 + Number(h)) * 60 + Number(m)) * 60_000 +
    Number(s) * 1000 +
    Number(fraction.padEnd(3, '0'));
  if (!Number.isSafeInteger(ms)) return null;
  return sign === '-' && ms !== 0 ? -ms : ms;
}

/** Canonical duration text, e.g. `P1DT2H30M` or `PT0.5S`. */
export function formatDuration(totalMs: number): string {
  if (totalMs === 0) return 'PT0S';
  const sign = totalMs < 0 ? '-' : '';
  let rest = Math.abs(totalMs);
  const days = Math.floor(rest / MS_PER_DAY);
  rest -= days * MS_PER_DAY;
  const hours = Math.floor(rest / 3_600_000);
  rest -= hours * 3_600_000;
  const minutes = Math.floor(rest / 60_000);
  rest -= minutes * 60_000;
  const seconds = Math.floor(rest / 1000);
  const millis = rest - seconds * 1000;
  let time = '';
  if (hours > 0) time += `${String(hours)}H`;
  if (minutes > 0) time += `${String(minutes)}M`;
  if (seconds > 0 || millis > 0) {
    time +=
      millis > 0
        ? `${String(seconds)}.${pad(millis, 3).replace(/0+$/, '')}S`
        : `${String(seconds)}S`;
  }
  return `${sign}P${days > 0 ? `${String(days)}D` : ''}${time === '' ? '' : `T${time}`}`;
}
