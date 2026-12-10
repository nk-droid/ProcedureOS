/**
 * Identifier conventions (S00 §8.1, §19.5, §19.12): `<prefix>_<ULID>` with an uppercase Crockford
 * base32 ULID. Generation lives outside pure packages (kernel `IdGenerator`); contracts only
 * describe and validate the format (T02-001, S02-DR-114).
 */

/** Every registered prefix. New prefixes need a PRG-CC entry in S00 §19.5. */
export const ID_PREFIXES = [
  // S00 §8.1
  'tnt',
  'ins',
  'rol',
  'rmp',
  'dlg',
  'src',
  'snp',
  'cls',
  'clr',
  'cct',
  'fsc',
  'smp',
  'cob',
  'ced',
  'cfa',
  'css',
  'crj',
  'prc',
  'drf',
  'pv',
  'prv',
  'tst',
  'trn',
  'sbx',
  'rpl',
  'cmp',
  'exr',
  'exi',
  'rvi',
  'run',
  'dec',
  'obl',
  'chk',
  'tmr',
  'ate',
  'prj',
  'stp',
  'asg',
  'apr',
  'frm',
  'evc',
  'evd',
  'eva',
  'eob',
  'dev',
  'wvr',
  'cap',
  'dsr',
  'qsc',
  'qlr',
  'qrs',
  'qfd',
  'cae',
  'xap',
  'rqc',
  'chg',
  'imp',
  'cdp',
  'hld',
  'mig',
  'mga',
  'ixn',
  'ijb',
  'ilk',
  'agd',
  'agi',
  'aud',
  'obx',
  'cor',
  'clm',
  'vss',
  'ipp',
  // S00 §19.5
  'ibe',
  'dlq',
  'ffl',
  'aar',
  'apv',
  'sod',
  'rmb',
  'org',
  'cfp',
  'upl',
  'dly',
  'eds',
  'dcm',
  'pap',
  'drv',
  'sbxid',
  'sin',
  'ntf',
  'rms',
  'eus',
  'lgh',
  'ffm',
  'fae',
  'rtr',
  'gco',
  'tcv',
  'svw',
  'mtd',
  'sim',
  'arq',
  'psn',
  'evp',
  'dsc',
  'cev',
  'rtn',
  'pur',
  'tex',
  'sbn',
  // S00 §19.12
  'dns',
  'fxm',
  'ipi',
] as const;

export type IdPrefix = (typeof ID_PREFIXES)[number];

/**
 * A prefixed identifier. The template-literal type keeps IDs of different entities apart at
 * compile time; boundaries still validate with `parseId`.
 */
export type PrefixedId<P extends IdPrefix> = `${P}_${string}`;

export type TenantId = PrefixedId<'tnt'>;
export type CorrelationId = PrefixedId<'cor'>;

/** Crockford base32 without I, L, O, U; first character ≤ 7 keeps the 48-bit timestamp valid. */
const ULID = '[0-7][0-9A-HJKMNP-TV-Z]{25}';

/** Any registered-looking ID: lowercase prefix of 2–5 letters, underscore, canonical ULID. */
/** Bare 26-character uppercase Crockford ULID, e.g. a client `commandId`. */
export const ULID_PATTERN = new RegExp(`^${ULID}$`);

export const ID_REGEX = new RegExp(`^([a-z]{2,5})_(${ULID})$`);

export const CORRELATION_ID_PATTERN = new RegExp(`^cor_${ULID}$`);

/** Outcome of a pure parse: a typed value or a stable reason code. */
export type ParseResult<T, R extends string = string> =
  { ok: true; value: T } | { ok: false; reason: R };

export type IdParseFailure = 'MALFORMED' | 'UNKNOWN_PREFIX' | 'WRONG_PREFIX';

const PREFIX_SET: ReadonlySet<string> = new Set(ID_PREFIXES);

export function isIdPrefix(value: string): value is IdPrefix {
  return PREFIX_SET.has(value);
}

/**
 * Parses `<prefix>_<ULID>`. Lowercase ULIDs are rejected (the canonical form is uppercase).
 * With `expected`, the prefix must match it.
 */
export function parseId<P extends IdPrefix>(
  value: string,
  expected: P,
): ParseResult<PrefixedId<P>, IdParseFailure>;
export function parseId(value: string): ParseResult<PrefixedId<IdPrefix>, IdParseFailure>;
export function parseId(
  value: string,
  expected?: IdPrefix,
): ParseResult<PrefixedId<IdPrefix>, IdParseFailure> {
  const match = ID_REGEX.exec(value);
  const prefix = match?.[1];
  if (prefix === undefined) return { ok: false, reason: 'MALFORMED' };
  if (!isIdPrefix(prefix)) return { ok: false, reason: 'UNKNOWN_PREFIX' };
  if (expected !== undefined && prefix !== expected) return { ok: false, reason: 'WRONG_PREFIX' };
  return { ok: true, value: value as PrefixedId<IdPrefix> };
}

export function isCorrelationId(value: string): value is CorrelationId {
  return CORRELATION_ID_PATTERN.test(value);
}
