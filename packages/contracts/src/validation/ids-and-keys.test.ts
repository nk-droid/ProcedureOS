import { describe, expect, it } from 'vitest';
import {
  zAnyId,
  zDecimalString,
  zId,
  zInstant,
  zIsoDuration,
  zKey,
  zVersionedRef,
} from './index.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('zId / zAnyId', () => {
  it('accepts only the expected prefix', () => {
    expect(ok(zId('run'), `run_${ULID}`)).toBe(true);
    expect(ok(zId('run'), `stp_${ULID}`)).toBe(false);
    expect(ok(zId('run'), `run_${ULID.toLowerCase()}`)).toBe(false);
  });

  it('accepts any registered prefix', () => {
    expect(ok(zAnyId, `stp_${ULID}`)).toBe(true);
    expect(ok(zAnyId, `zzz_${ULID}`)).toBe(false);
    expect(ok(zAnyId, 'x'.repeat(10_000))).toBe(false);
  });
});

describe('zInstant / zIsoDuration', () => {
  it('accepts canonical values only', () => {
    expect(zInstant.parse('2026-12-16T09:30:00.000Z')).toBe('2026-12-16T09:30:00.000Z');
    expect(ok(zInstant, '2026-12-16T09:30:00Z')).toBe(false);
    expect(ok(zInstant, '2026-02-30T00:00:00.000Z')).toBe(false);
    expect(zIsoDuration.parse('PT120S')).toBe('PT120S');
    expect(ok(zIsoDuration, '120')).toBe(false);
  });
});

describe('zKey', () => {
  it.each(['completeStep', 'step_execution', 'pos.x.enabled', 'tenant.admin', 'a'])(
    'accepts %s',
    (key) => {
      expect(ok(zKey, key)).toBe(true);
    },
  );

  it.each(['Complete', '1st', 'a..b', 'a.', 'has space', 'a\nb', '', 'x'.repeat(129)])(
    'rejects %j',
    (key) => {
      expect(ok(zKey, key)).toBe(false);
    },
  );
});

describe('zVersionedRef', () => {
  it('accepts kind:key@semver and can pin the kind', () => {
    expect(ok(zVersionedRef(), 'evidence:scoped-containment@1.0.0')).toBe(true);
    expect(ok(zVersionedRef('schema'), 'schema:scoped-quality-context@1.0.0')).toBe(true);
    expect(ok(zVersionedRef('schema'), 'evidence:scoped-containment@1.0.0')).toBe(false);
  });

  it.each([
    'evidence:x@1.0',
    'evidence:x@01.0.0',
    'evidence:x@1.0.0-beta',
    'Evidence:x@1.0.0',
    'x@1.0.0',
  ])('rejects %s', (ref) => {
    expect(ok(zVersionedRef(), ref)).toBe(false);
  });
});

describe('zDecimalString', () => {
  it.each(['0', '-1', '12.50', '0.000001', '123456789012345678901234567890'])(
    'accepts %s',
    (value) => {
      expect(ok(zDecimalString(), value)).toBe(true);
    },
  );

  it.each(['1e3', '1E-3', '+1', '01', '1.', '.5', 'NaN', 'Infinity', '1,000', ' 1'])(
    'rejects %s',
    (value) => {
      expect(ok(zDecimalString(), value)).toBe(false);
    },
  );

  it('limits the scale when asked', () => {
    expect(ok(zDecimalString({ maxScale: 2 }), '1.25')).toBe(true);
    expect(ok(zDecimalString({ maxScale: 2 }), '1.255')).toBe(false);
  });
});
