import { describe, expect, it } from 'vitest';
import { ID_PREFIXES, isCorrelationId, isIdPrefix, parseId } from './ids.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';

describe('parseId', () => {
  it('accepts a known prefix with an uppercase Crockford ULID', () => {
    expect(parseId(`tnt_${ULID}`)).toEqual({ ok: true, value: `tnt_${ULID}` });
    expect(parseId(`sbxid_${ULID}`)).toEqual({ ok: true, value: `sbxid_${ULID}` });
  });

  it('narrows to the expected prefix', () => {
    expect(parseId(`tnt_${ULID}`, 'tnt').ok).toBe(true);
    expect(parseId(`ins_${ULID}`, 'tnt')).toEqual({ ok: false, reason: 'WRONG_PREFIX' });
  });

  it('rejects unknown prefixes', () => {
    expect(parseId(`zzz_${ULID}`)).toEqual({ ok: false, reason: 'UNKNOWN_PREFIX' });
  });

  it.each([
    ['lowercase ulid', `tnt_${ULID.toLowerCase()}`],
    ['short ulid', `tnt_${ULID.slice(1)}`],
    ['long ulid', `tnt_${ULID}0`],
    ['excluded letter I', `tnt_${ULID.slice(0, -1)}I`],
    ['excluded letter U', `tnt_${ULID.slice(0, -1)}U`],
    ['timestamp overflow', `tnt_8${ULID.slice(1)}`],
    ['missing separator', `tnt${ULID}`],
    ['uppercase prefix', `TNT_${ULID}`],
    ['empty', ''],
  ])('rejects %s as malformed', (_label, value) => {
    expect(parseId(value)).toEqual({ ok: false, reason: 'MALFORMED' });
  });
});

describe('prefix registry', () => {
  it('has no duplicates and only 2-5 lowercase letters', () => {
    expect(new Set(ID_PREFIXES).size).toBe(ID_PREFIXES.length);
    for (const prefix of ID_PREFIXES) expect(prefix).toMatch(/^[a-z]{2,5}$/);
  });

  it('recognises registered prefixes only', () => {
    expect(isIdPrefix('tnt')).toBe(true);
    expect(isIdPrefix('nope')).toBe(false);
  });
});

describe('isCorrelationId', () => {
  it('accepts cor_ ids and nothing else', () => {
    expect(isCorrelationId(`cor_${ULID}`)).toBe(true);
    expect(isCorrelationId(`tnt_${ULID}`)).toBe(false);
    expect(isCorrelationId('cor_abc')).toBe(false);
  });
});
