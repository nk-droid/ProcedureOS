import { describe, expect, it } from 'vitest';
import {
  checkIdentifier,
  isDomain,
  isExtensionKey,
  isLowerCamelIdentifier,
  isProcedureKey,
  isReservedExtensionKey,
} from '../../src/common/ids.js';
import { PARSE_LIMITS, utf8ByteLength } from '../../src/common/limits.js';
import {
  formatKeyRef,
  formatVersionedRef,
  parseKeyRef,
  parseVersionedRef,
} from '../../src/common/refs.js';
import { isSemver, parseSemver, SEMVER_PATTERN } from '../../src/common/semver.js';

describe('identifiers (S06-DR-009, S06-DR-034)', () => {
  it('accepts IDs up to 64 characters and rejects 65', () => {
    expect(checkIdentifier(`a${'b'.repeat(63)}`)).toEqual({ ok: true });
    expect(checkIdentifier(`a${'b'.repeat(64)}`)).toEqual({ ok: false, reason: 'PATTERN' });
  });

  it.each(['Step', '1step', 'step-1', 'step.one', '_x', '', 'stép'])('rejects %j', (id) => {
    expect(checkIdentifier(id)).toEqual({ ok: false, reason: 'PATTERN' });
  });

  it.each(['constructor', 'prototype', 'process', 'return', 'globalThis', '__proto__'])(
    'rejects reserved %s',
    (id) => {
      expect(checkIdentifier(id)).toEqual({ ok: false, reason: 'RESERVED' });
    },
  );

  it('separates the ID_STYLE hint from validity', () => {
    expect(checkIdentifier('review_step').ok).toBe(true);
    expect(isLowerCamelIdentifier('review_step')).toBe(false);
    expect(isLowerCamelIdentifier('reviewStep2')).toBe(true);
  });

  it('checks procedure keys, domains and extension keys (S06-DR-008, S06-DR-010)', () => {
    expect(isProcedureKey('quality.incoming-inspection')).toBe(true);
    expect(isProcedureKey('Quality.x')).toBe(false);
    expect(isProcedureKey(Array.from({ length: 9 }, () => 'a').join('.'))).toBe(false);
    expect(isProcedureKey(Array.from({ length: 4 }, () => 'a'.repeat(60)).join('.'))).toBe(false);
    expect(isDomain('manufacturing')).toBe(true);
    expect(isDomain('Manufacturing')).toBe(false);
    expect(isExtensionKey('x-acme-note')).toBe(true);
    expect(isExtensionKey('x-')).toBe(false);
    expect(isExtensionKey('x-Acme')).toBe(false);
    expect(isReservedExtensionKey('x-pos-extraction')).toBe(true);
    expect(isReservedExtensionKey('x-acme')).toBe(false);
  });
});

describe('semver (S06-DR-010)', () => {
  it('parses versions with prerelease but no build metadata', () => {
    expect(parseSemver('1.2.3-rc.1')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['rc', '1'],
    });
    expect(parseSemver('1.2.3+build.5')).toBeNull();
    expect(SEMVER_PATTERN.test('1.2.3+build.5')).toBe(true);
  });

  it.each(['1.2', '01.2.3', '1.2.3-01', 'v1.2.3', '1.2.3-', '99999999999999999.0.0'])(
    'rejects %s',
    (version) => {
      expect(isSemver(version)).toBe(false);
    },
  );
});

describe('refs (S06-DR-011)', () => {
  it('parses and formats versioned refs', () => {
    const parsed = parseVersionedRef('context-contract:quality.incoming@1.0.0');
    expect(parsed).toEqual({
      ok: true,
      ref: { kind: 'context-contract', key: 'quality.incoming', version: '1.0.0' },
    });
    expect(
      formatVersionedRef({ kind: 'context-contract', key: 'quality.incoming', version: '1.0.0' }),
    ).toBe('context-contract:quality.incoming@1.0.0');
  });

  it.each([
    ['evidence:photo', 'SYNTAX'],
    ['photo@1.0.0', 'SYNTAX'],
    [':photo@1.0.0', 'SYNTAX'],
    ['widget:photo@1.0.0', 'KIND'],
    ['evidence:Photo@1.0.0', 'KEY'],
    ['evidence:ph@to@1.0.0', 'KEY'],
    ['evidence:photo@1.0', 'VERSION'],
    ['evidence:photo@1.0.0+b1', 'VERSION'],
    [`evidence:${'a'.repeat(129)}@1.0.0`, 'KEY'],
  ])('rejects %s as %s', (value, reason) => {
    expect(parseVersionedRef(value)).toEqual({ ok: false, reason });
  });

  it('narrows the accepted kinds per field', () => {
    expect(parseVersionedRef('action:notify@1.0.0', ['evidence'])).toEqual({
      ok: false,
      reason: 'KIND_NOT_ALLOWED',
    });
  });

  it('parses key refs whose key contains colons', () => {
    const parsed = parseKeyRef('source-clause:SOP-12:4.2.1');
    expect(parsed).toEqual({ ok: true, ref: { kind: 'source-clause', key: 'SOP-12:4.2.1' } });
    expect(formatKeyRef({ kind: 'source-clause', key: 'SOP-12:4.2.1' })).toBe(
      'source-clause:SOP-12:4.2.1',
    );
    expect(parseKeyRef('role-mapping:-x')).toEqual({ ok: false, reason: 'KEY' });
    expect(parseKeyRef('evidence:x')).toEqual({ ok: false, reason: 'KIND' });
    expect(parseKeyRef('config:a', ['role-mapping'])).toEqual({
      ok: false,
      reason: 'KIND_NOT_ALLOWED',
    });
  });
});

describe('utf8ByteLength (S06-DR-001)', () => {
  it('matches TextEncoder for every class of code unit', () => {
    const samples = ['', 'abc', 'é', '€', '😀', 'a\uD800b', '\uDC00', 'x😀€é'];
    for (const text of samples) {
      expect(utf8ByteLength(text)).toBe(new TextEncoder().encode(text).length);
    }
  });

  it('measures the 1 MiB boundary', () => {
    expect(utf8ByteLength('a'.repeat(PARSE_LIMITS.maxBytes))).toBe(1_048_576);
    expect(utf8ByteLength(`${'a'.repeat(PARSE_LIMITS.maxBytes - 1)}é`)).toBe(1_048_577);
  });
});
