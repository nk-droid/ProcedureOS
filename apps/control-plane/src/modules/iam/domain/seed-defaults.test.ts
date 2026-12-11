import { ROLE_TEMPLATE_KEYS, SOD_RULE_KEYS, isPermissionKey } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SOD_POLICIES, TEMPLATE_ROLE_SEEDS } from './seed-defaults.js';

describe('template role seeds', () => {
  it('cover the 11 templates with names and 1–50 catalog grants each', () => {
    expect(TEMPLATE_ROLE_SEEDS.map((seed) => seed.key)).toEqual([...ROLE_TEMPLATE_KEYS]);
    for (const seed of TEMPLATE_ROLE_SEEDS) {
      expect(seed.name.length).toBeGreaterThan(0);
      expect(seed.name.length).toBeLessThanOrEqual(80);
      expect(seed.permissions.length).toBeGreaterThanOrEqual(1);
      expect(seed.permissions.length).toBeLessThanOrEqual(50);
      for (const grant of seed.permissions) expect(isPermissionKey(grant.key)).toBe(true);
    }
  });
});

describe('SoD defaults', () => {
  it('seed every rule once', () => {
    expect(DEFAULT_SOD_POLICIES.map((p) => p.ruleKey).sort()).toEqual([...SOD_RULE_KEYS].sort());
  });

  it('lock the requester and performer rules', () => {
    const locked = DEFAULT_SOD_POLICIES.filter((p) => p.locked).map((p) => p.ruleKey);
    expect(locked).toEqual(
      expect.arrayContaining(['REQUESTER_SELF_APPROVAL', 'PERFORMER_SOLE_APPROVER']),
    );
    expect(
      DEFAULT_SOD_POLICIES.find((p) => p.ruleKey === 'ADMIN_SELF_GRANT_CONTROLLED')?.mode,
    ).toBe('DISABLED');
  });
});
