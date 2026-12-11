import type { FlagValue, Instant, TenantId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { defineFlag } from './define-flag.js';
import { NO_FLAG_ROWS, evaluateFlag, flagRowsOf } from './evaluator.js';
import type { StoredFlag } from './evaluator.js';

const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const LATER = '2026-12-11T10:00:00.001Z' as Instant;
const TENANT = 'tnt_01JF0000000000000000000001' as TenantId;

const enabled = (on: boolean): FlagValue => ({ type: 'boolean', enabled: on });

const flag = defineFlag({
  key: 'pos.x.enabled',
  type: 'boolean',
  default: false,
  owner: 'S02',
  description: 'Example flag',
});

const layout = defineFlag({
  key: 'pos.runtime.stepLayout',
  type: 'variant',
  variants: ['compact', 'two-column'],
  default: 'compact',
  owner: 'S10',
  description: 'Layout of the step screen',
});

let n = 0;
function row(value: FlagValue, tenantId: TenantId | null, expiresAt: Instant | null = null) {
  n += 1;
  return {
    id: `ffl_01JF00000000000000000000${String(n).padStart(2, '0')}`,
    key: flag.key,
    tenantId,
    value,
    revision: 1,
    expiresAt,
  } as StoredFlag;
}

describe('evaluateFlag (S02-DR-110): tenant → global → default', () => {
  it('takes the tenant override first', () => {
    const rows = { tenant: row(enabled(false), TENANT), global: row(enabled(true), null) };
    expect(evaluateFlag(flag, rows, NOW)).toEqual({
      value: enabled(false),
      source: 'TENANT',
      expired: false,
    });
  });

  it('falls back to the global row, then to the code default', () => {
    expect(evaluateFlag(flag, { tenant: null, global: row(enabled(true), null) }, NOW)).toEqual({
      value: enabled(true),
      source: 'GLOBAL',
      expired: false,
    });
    expect(evaluateFlag(flag, NO_FLAG_ROWS, NOW)).toEqual({
      value: enabled(false),
      source: 'DEFAULT',
      expired: false,
    });
  });

  it('skips an expired row and reports it', () => {
    const rows = {
      tenant: row(enabled(true), TENANT, NOW),
      global: row(enabled(false), null, LATER),
    };
    expect(evaluateFlag(flag, rows, NOW)).toEqual({
      value: enabled(false),
      source: 'GLOBAL',
      expired: true,
    });
  });

  it('evaluates an expired definition to its default whatever is stored', () => {
    const expiring = defineFlag({
      key: 'pos.x.enabled',
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'Example flag',
      expiresAt: NOW,
    });
    const rows = { tenant: row(enabled(true), TENANT), global: row(enabled(true), null) };
    expect(evaluateFlag(expiring, rows, NOW)).toEqual({
      value: enabled(false),
      source: 'DEFAULT',
      expired: true,
    });
    expect(evaluateFlag(expiring, rows, '2026-12-11T09:59:59.999Z' as Instant).source).toBe(
      'TENANT',
    );
  });

  it('skips stored values that no longer fit the definition', () => {
    const removed = row({ type: 'variant', variant: 'wide' }, TENANT);
    const kept = row({ type: 'variant', variant: 'two-column' }, null);
    expect(evaluateFlag(layout, { tenant: removed, global: kept }, NOW)).toMatchObject({
      value: { type: 'variant', variant: 'two-column' },
      source: 'GLOBAL',
    });
    expect(
      evaluateFlag(flag, { tenant: row(kept.value, TENANT), global: null }, NOW),
    ).toMatchObject({ source: 'DEFAULT' });
  });
});

describe('flagRowsOf', () => {
  it('splits rows read for several keys into one key’s override and global row', () => {
    const override = row(enabled(true), TENANT);
    const global = row(enabled(false), null);
    const other = { ...row(enabled(true), TENANT), key: 'pos.y.enabled' };
    expect(flagRowsOf([other, global, override], flag.key)).toEqual({ tenant: override, global });
    expect(flagRowsOf([other], flag.key)).toEqual(NO_FLAG_ROWS);
  });
});
