/**
 * Retry delays for interactive reads (S15-DR-021, design §5.2): full jitter with a 250 ms base,
 * never shorter than the upstream's `Retry-After`.
 */

export type BackoffOptions = {
  /** Ceiling of attempt 0; doubles per attempt. */
  readonly baseMs: number;
  /** Largest jittered ceiling. */
  readonly capMs: number;
};

export const INTERACTIVE_BACKOFF: BackoffOptions = Object.freeze({ baseMs: 250, capMs: 5_000 });

/** Exponent limit so the ceiling never overflows. */
const MAX_EXPONENT = 30;

/** The jitter ceiling for `attempt` (0-based): `min(cap, base · 2^attempt)`. */
export function backoffCeiling(attempt: number, options: BackoffOptions): number {
  const exponent = Number.isFinite(attempt)
    ? Math.min(Math.max(Math.floor(attempt), 0), MAX_EXPONENT)
    : 0;
  return Math.min(options.capMs, options.baseMs * 2 ** exponent);
}

/**
 * Full-jitter delay: uniform over `[0, ceiling)` from `random` (expected in `[0, 1)`; other values
 * are clamped), then raised to `retryAfterMs` when the upstream asked for longer.
 */
export function fullJitterDelay(
  attempt: number,
  random: () => number,
  options: BackoffOptions = INTERACTIVE_BACKOFF,
  retryAfterMs?: number,
): number {
  const draw = random();
  const unit = Number.isFinite(draw) ? Math.min(Math.max(draw, 0), 1) : 0;
  const ceiling = backoffCeiling(attempt, options);
  const jittered = Math.min(Math.floor(unit * ceiling), Math.max(ceiling - 1, 0));
  return Math.max(jittered, retryAfterMs ?? 0);
}

/** `Retry-After` delay-seconds: digits only, at most 10 of them (S15 T15-007 edge cases). */
const DELAY_SECONDS = /^\d{1,10}$/;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const LONG_DAY = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
const MONTH = `(${MONTHS.join('|')})`;
const TIME = '(\\d{2}):(\\d{2}):(\\d{2})';
/** RFC 9110 §5.6.7: IMF-fixdate, then the obsolete RFC 850 and asctime forms. */
const IMF_FIXDATE = new RegExp(`^${DAY}, (\\d{2}) ${MONTH} (\\d{4}) ${TIME} GMT$`);
const RFC850_DATE = new RegExp(`^${LONG_DAY}, (\\d{2})-${MONTH}-(\\d{2}) ${TIME} GMT$`);
const ASCTIME_DATE = new RegExp(`^${DAY} ${MONTH} ( \\d|\\d{2}) ${TIME} (\\d{4})$`);

type DateParts = {
  readonly year: number;
  readonly month: string;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

function partsOf(value: string): DateParts | undefined {
  const imf = IMF_FIXDATE.exec(value);
  if (imf !== null) {
    const [, day, month, year, hour, minute, second] = imf;
    return toParts(year, month, day, hour, minute, second);
  }
  const rfc850 = RFC850_DATE.exec(value);
  if (rfc850 !== null) {
    const [, day, month, shortYear, hour, minute, second] = rfc850;
    // Retry-After dates are near-future, so a two-digit year reads as 20yy.
    return toParts(`20${shortYear ?? ''}`, month, day, hour, minute, second);
  }
  const asctime = ASCTIME_DATE.exec(value);
  if (asctime !== null) {
    const [, month, day, hour, minute, second, year] = asctime;
    return toParts(year, month, day?.trim(), hour, minute, second);
  }
  return undefined;
}

function toParts(...fields: readonly (string | undefined)[]): DateParts | undefined {
  const [year, month, day, hour, minute, second] = fields;
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return undefined;
  }
  return {
    year: Number(year),
    month,
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
  };
}

/** Epoch ms of an HTTP-date, or `undefined` when it is malformed or not a real calendar time. */
export function parseHttpDate(value: string): number | undefined {
  const parts = partsOf(value);
  if (parts === undefined) return undefined;
  const monthIndex = MONTHS.indexOf(parts.month);
  const ms = Date.UTC(parts.year, monthIndex, parts.day, parts.hour, parts.minute, parts.second);
  const check = new Date(ms);
  const exact =
    check.getUTCFullYear() === parts.year &&
    check.getUTCMonth() === monthIndex &&
    check.getUTCDate() === parts.day &&
    check.getUTCHours() === parts.hour &&
    check.getUTCMinutes() === parts.minute &&
    check.getUTCSeconds() === parts.second;
  return exact ? ms : undefined;
}

/**
 * Milliseconds to wait from a `Retry-After` header: delay-seconds or an HTTP-date relative to
 * `nowMs` (a past date means "now"). Negative, fractional or otherwise malformed values are
 * ignored (`undefined`), as is an absent header.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number,
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (DELAY_SECONDS.test(trimmed)) return Number(trimmed) * 1_000;
  const at = parseHttpDate(trimmed);
  return at === undefined ? undefined : Math.max(0, at - nowMs);
}
