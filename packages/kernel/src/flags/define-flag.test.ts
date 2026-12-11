import type { Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { FlagDefinitionError, FlagRegistry, defineFlag } from './define-flag.js';
import type { FlagSpec } from './define-flag.js';

const boolean = {
  key: 'pos.designer.aiDrafts',
  type: 'boolean',
  default: false,
  owner: 'S09',
  description: 'AI-assisted procedure drafts in the designer',
} satisfies FlagSpec;

const variant = {
  key: 'pos.runtime.stepLayout',
  type: 'variant',
  variants: ['compact', 'two-column'],
  default: 'compact',
  owner: 'S10',
  description: 'Layout of the step screen',
  expiresAt: '2027-03-01T00:00:00.000Z' as Instant,
} satisfies FlagSpec;

function invalid(spec: Record<string, unknown>): string {
  try {
    defineFlag(spec as FlagSpec);
  } catch (error) {
    if (error instanceof FlagDefinitionError) return error.message;
    throw error;
  }
  throw new Error('expected a FlagDefinitionError');
}

describe('defineFlag (S02-DR-110)', () => {
  it('freezes a boolean flag with its default as a value', () => {
    const flag = defineFlag(boolean);
    expect(flag).toEqual({
      key: 'pos.designer.aiDrafts',
      type: 'boolean',
      default: { type: 'boolean', enabled: false },
      variants: [],
      owner: 'S09',
      description: 'AI-assisted procedure drafts in the designer',
      expiresAt: undefined,
    });
    expect(Object.isFrozen(flag)).toBe(true);
    expect(Object.isFrozen(flag.default)).toBe(true);
  });

  it('keeps the variants and expiry of a variant flag', () => {
    const flag = defineFlag(variant);
    expect(flag).toMatchObject({
      type: 'variant',
      default: { type: 'variant', variant: 'compact' },
      variants: ['compact', 'two-column'],
      expiresAt: '2027-03-01T00:00:00.000Z',
    });
    expect(Object.isFrozen(flag.variants)).toBe(true);
  });

  it.each([
    ['a key outside pos.*', { ...boolean, key: 'designer.aiDrafts' }, /key must match/],
    ['a key of one segment', { ...boolean, key: 'pos.designer' }, /key must match/],
    ['a key over 128 characters', { ...boolean, key: `pos.x.${'a'.repeat(123)}` }, /key/],
    ['an owner that is not a spec', { ...boolean, owner: 'designer' }, /owner/],
    ['an empty description', { ...boolean, description: '  ' }, /description/],
    ['a description with controls', { ...boolean, description: 'a\u0007b' }, /description/],
    ['a long description', { ...boolean, description: 'x'.repeat(501) }, /description/],
    ['an expiry that is not an instant', { ...boolean, expiresAt: '2027-03-01' }, /expiresAt/],
    ['a non-boolean default', { ...boolean, default: 'on' }, /default must be a boolean/],
    ['an unknown type', { ...boolean, type: 'number' }, /type must be/],
    ['no variants', { ...variant, variants: [] }, /1 to 16/],
    [
      '17 variants',
      { ...variant, variants: Array.from({ length: 17 }, (_, i) => `v${String(i)}`) },
      /1 to 16/,
    ],
    ['a bad variant name', { ...variant, variants: ['compact', 'Two Column'] }, /variant names/],
    ['duplicate variants', { ...variant, variants: ['compact', 'compact'] }, /duplicates/],
    ['a default outside the variants', { ...variant, default: 'wide' }, /one of the variants/],
  ])('refuses %s', (_name, spec, problem) => {
    expect(invalid(spec)).toMatch(problem);
  });
});

describe('FlagRegistry', () => {
  it('lists flags by key and finds them', () => {
    const registry = new FlagRegistry().register(defineFlag(variant)).register(defineFlag(boolean));
    expect(registry.list().map((f) => f.key)).toEqual([
      'pos.designer.aiDrafts',
      'pos.runtime.stepLayout',
    ]);
    expect(registry.get('pos.designer.aiDrafts')?.type).toBe('boolean');
    expect(registry.get('pos.x.unknown')).toBeUndefined();
  });

  it('refuses duplicates, hand-made definitions and late registrations', () => {
    const registry = new FlagRegistry().register(defineFlag(boolean));
    expect(() => registry.register(defineFlag(boolean))).toThrow(/already registered/);
    expect(() => registry.register({ ...defineFlag(variant) })).toThrow(/use defineFlag/);
    registry.seal();
    expect(registry.sealed).toBe(true);
    expect(() => registry.register(defineFlag(variant))).toThrow(/sealed/);
  });
});
