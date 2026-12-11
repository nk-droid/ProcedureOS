import { describe, expect, it } from 'vitest';
import {
  FLAG_KEY_PATTERN,
  FeatureFlagView,
  FlagSetAuditPayload,
  FlagValue,
  ListFeatureFlagsParams,
  SetFeatureFlagPayload,
  SetFeatureFlagResult,
} from './flags.js';

const FLAG_ID = 'ffl_01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const REASON = 'Pilot line 4 trial';

describe('flag keys (S02-DR-110)', () => {
  it.each(['pos.designer.aiDrafts', 'pos.x.enabled', 'pos.kernel.replicaReads', 'pos.a1.b.c2'])(
    'accepts %s',
    (key) => {
      expect(FLAG_KEY_PATTERN.test(key)).toBe(true);
    },
  );

  it.each(['pos.designer', 'designer.aiDrafts', 'pos.Designer.x', 'pos.x.', 'pos.x.a-b', 'pos..x'])(
    'rejects %s',
    (key) => {
      expect(FLAG_KEY_PATTERN.test(key)).toBe(false);
    },
  );
});

describe('FlagValue', () => {
  it('is a boolean or a named variant, nothing else', () => {
    expect(FlagValue.safeParse({ type: 'boolean', enabled: false }).success).toBe(true);
    expect(FlagValue.safeParse({ type: 'variant', variant: 'two-column' }).success).toBe(true);
    expect(FlagValue.safeParse({ type: 'boolean', enabled: 'yes' }).success).toBe(false);
    expect(FlagValue.safeParse({ type: 'variant', variant: 'Two Column' }).success).toBe(false);
    expect(FlagValue.safeParse({ type: 'boolean', enabled: true, extra: 1 }).success).toBe(false);
    expect(FlagValue.safeParse({ type: 'number', value: 3 }).success).toBe(false);
  });
});

describe('setFeatureFlag', () => {
  const payload = {
    key: 'pos.x.enabled',
    value: { type: 'boolean', enabled: true },
    reason: REASON,
  };

  it('takes a value, or null to delete the override', () => {
    expect(SetFeatureFlagPayload.safeParse(payload).success).toBe(true);
    expect(SetFeatureFlagPayload.safeParse({ ...payload, value: null }).success).toBe(true);
    expect(SetFeatureFlagPayload.safeParse({ key: payload.key, reason: REASON }).success).toBe(
      false,
    );
  });

  it('needs a reason of 10 to 500 safe characters', () => {
    expect(SetFeatureFlagPayload.safeParse({ ...payload, reason: 'too short' }).success).toBe(
      false,
    );
    expect(SetFeatureFlagPayload.safeParse({ ...payload, reason: 'x'.repeat(501) }).success).toBe(
      false,
    );
    expect(
      SetFeatureFlagPayload.safeParse({ ...payload, reason: 'Pilot\u0000line 4 trial' }).success,
    ).toBe(false);
  });

  it('refuses tenant or scope fields: the tenant comes from the context', () => {
    expect(SetFeatureFlagPayload.safeParse({ ...payload, tenantId: 'tnt_x' }).success).toBe(false);
    expect(SetFeatureFlagPayload.safeParse({ ...payload, global: true }).success).toBe(false);
  });

  it('answers with the override, or none', () => {
    expect(SetFeatureFlagResult.safeParse({ flagId: FLAG_ID, revision: 2 }).success).toBe(true);
    expect(SetFeatureFlagResult.safeParse({ flagId: null, revision: 0 }).success).toBe(true);
    expect(SetFeatureFlagResult.safeParse({ flagId: 'rol_x', revision: 1 }).success).toBe(false);
  });
});

describe('listFeatureFlags', () => {
  it('filters by an optional key prefix', () => {
    expect(ListFeatureFlagsParams.safeParse({}).success).toBe(true);
    expect(ListFeatureFlagsParams.safeParse({ prefix: 'pos.designer' }).success).toBe(true);
    expect(ListFeatureFlagsParams.safeParse({ prefix: 'pos designer' }).success).toBe(false);
  });

  it('shows the effective value, its source and the override to name in expected', () => {
    const view = {
      key: 'pos.x.enabled',
      type: 'boolean',
      effective: { type: 'boolean', enabled: true },
      source: 'TENANT',
      flagId: FLAG_ID,
      revision: 3,
      owner: 'S02',
      description: 'Example flag',
      expiresAt: '2027-03-01T00:00:00.000Z',
    };
    expect(FeatureFlagView.safeParse(view).success).toBe(true);
    expect(FeatureFlagView.safeParse({ ...view, source: 'OVERRIDE' }).success).toBe(false);
    expect(FeatureFlagView.safeParse({ ...view, owner: 'designer' }).success).toBe(false);
  });
});

describe('FlagSetAuditPayload', () => {
  it('records the change without tenant or principal data', () => {
    const entry = {
      key: 'pos.x.enabled',
      before: null,
      after: { type: 'boolean', enabled: true },
      reason: REASON,
    };
    expect(FlagSetAuditPayload.safeParse(entry).success).toBe(true);
    expect(FlagSetAuditPayload.safeParse({ ...entry, accountId: '557058:abc' }).success).toBe(
      false,
    );
  });
});
