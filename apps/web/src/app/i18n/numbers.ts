/**
 * Locale-safe numeric and date input (S17-DR-064, design §5.7.6). Values are submitted as
 * canonical strings — decimals per D-23 (`^-?(0|[1-9]\d*)(\.\d+)?$`), date-only fields as
 * `YYYY-MM-DD` — and formatted back for display without passing through a float, so a locale
 * switch never changes a stored value (NFR-UX-004).
 */

/**
 * D-23 canonical decimal string (contracts `DECIMAL_STRING_PATTERN`, equality tested). Kept local
 * because importing the contracts validation module would bundle Zod.
 */
export const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export type NumberSymbols = {
  readonly group: string;
  readonly decimal: string;
  readonly minus: string;
  /** Digits in the last integer group and in the groups before it (3/3, or 3/2 for en-IN). */
  readonly primaryGroup: number;
  readonly secondaryGroup: number;
};

const symbolsCache = new Map<string, NumberSymbols>();

/** Separators derived from `Intl.NumberFormat(locale).formatToParts` (design §5.7.6). */
export function numberSymbols(locale: string): NumberSymbols {
  const cached = symbolsCache.get(locale);
  if (cached !== undefined) return cached;
  const format = new Intl.NumberFormat(locale, { useGrouping: true });
  const parts = format.formatToParts(-1234567890.5);
  const integerGroups = parts.filter((part) => part.type === 'integer').map((p) => p.value.length);
  const symbols: NumberSymbols = {
    group: parts.find((part) => part.type === 'group')?.value ?? ',',
    decimal: parts.find((part) => part.type === 'decimal')?.value ?? '.',
    minus: parts.find((part) => part.type === 'minusSign')?.value ?? '-',
    primaryGroup: integerGroups.at(-1) ?? 3,
    secondaryGroup: integerGroups.at(-2) ?? 3,
  };
  symbolsCache.set(locale, symbols);
  return symbols;
}

const SPACE_LIKE = new Set([' ', ' ', ' ']);
const APOSTROPHE_LIKE = new Set(["'", '’']);

/** Users type a plain space or apostrophe where the locale prints a narrow or no-break one. */
function isGroupChar(char: string, group: string): boolean {
  if (char === group) return true;
  if (SPACE_LIKE.has(group)) return SPACE_LIKE.has(char);
  if (APOSTROPHE_LIKE.has(group)) return APOSTROPHE_LIKE.has(char);
  return false;
}

/** Group separators must sit on group boundaries, so `1.5` in `de-DE` is rejected, not 15. */
function groupsValid(chunks: readonly string[], symbols: NumberSymbols): boolean {
  if (chunks.length === 1) return true;
  const [first = '', ...rest] = chunks;
  const last = rest.at(-1) ?? '';
  const middle = rest.slice(0, -1);
  return (
    first.length >= 1 &&
    first.length <= (rest.length === 1 ? symbols.primaryGroup : symbols.secondaryGroup) &&
    last.length === symbols.primaryGroup &&
    middle.every((chunk) => chunk.length === symbols.secondaryGroup)
  );
}

function canonicalize(negative: boolean, integer: string, fraction: string | undefined): string {
  const digits = integer.replace(/^0+(?=\d)/, '');
  const zero = /^0$/.test(digits) && (fraction === undefined || /^0+$/.test(fraction));
  const sign = negative && !zero ? '-' : '';
  return `${sign}${digits}${fraction === undefined ? '' : `.${fraction}`}`;
}

export type DecimalParse =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly reason: 'EMPTY' | 'INVALID' };

/** Parses user input in `locale` into a D-23 canonical decimal string. */
export function parseLocaleDecimal(input: string, locale: string): DecimalParse {
  const symbols = numberSymbols(locale);
  let text = input.trim();
  if (text === '') return { ok: false, reason: 'EMPTY' };
  let negative = false;
  if (text.startsWith('-') || text.startsWith(symbols.minus) || text.startsWith('−')) {
    negative = true;
    text = text.slice(text.startsWith(symbols.minus) ? symbols.minus.length : 1).trimStart();
  }
  const decimalAt = text.lastIndexOf(symbols.decimal);
  const integerText = decimalAt === -1 ? text : text.slice(0, decimalAt);
  const fraction = decimalAt === -1 ? undefined : text.slice(decimalAt + symbols.decimal.length);
  const chunks: string[] = [];
  let chunk = '';
  for (const char of integerText) {
    if (isGroupChar(char, symbols.group)) {
      chunks.push(chunk);
      chunk = '';
    } else {
      chunk += char;
    }
  }
  chunks.push(chunk);
  if (!chunks.every((chunk) => /^\d+$/.test(chunk)) || !groupsValid(chunks, symbols)) {
    return { ok: false, reason: 'INVALID' };
  }
  if (fraction !== undefined && !/^\d+$/.test(fraction)) return { ok: false, reason: 'INVALID' };
  const value = canonicalize(negative, chunks.join(''), fraction);
  return CANONICAL_DECIMAL.test(value) ? { ok: true, value } : { ok: false, reason: 'INVALID' };
}

/** Formats a canonical decimal for display in `locale`, keeping every digit (no float). */
export function formatCanonicalDecimal(value: string, locale: string): string {
  if (!CANONICAL_DECIMAL.test(value)) throw new RangeError(`Not a canonical decimal: ${value}`);
  const symbols = numberSymbols(locale);
  const negative = value.startsWith('-');
  const [integer = '0', fraction] = (negative ? value.slice(1) : value).split('.');
  const grouped = new Intl.NumberFormat(locale, { useGrouping: true }).format(BigInt(integer));
  return `${negative ? symbols.minus : ''}${grouped}${
    fraction === undefined ? '' : `${symbols.decimal}${fraction}`
  }`;
}

/** A calendar date as submitted by date-only fields (`YYYY-MM-DD`), or `undefined`. */
export function canonicalDateOnly(value: string): string | undefined {
  const match = DATE_ONLY.exec(value.trim());
  if (match === null) return undefined;
  const [, year = '', month = '', day = ''] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const valid =
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day);
  return valid ? `${year}-${month}-${day}` : undefined;
}

/** The calendar date of an instant in `timeZone`, as `YYYY-MM-DD`. */
export function instantToDateOnly(instant: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Formats a date-only value for display without shifting it through a timezone. */
export function formatDateOnly(value: string, locale: string): string {
  const canonical = canonicalDateOnly(value);
  if (canonical === undefined) throw new RangeError(`Not a date-only value: ${value}`);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${canonical}T00:00:00Z`),
  );
}
