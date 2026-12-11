import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fieldErrorsFromZod, formatPath } from './field-errors.js';

const schema = z.strictObject({
  query: z.literal('getSystemStatus'),
  params: z.strictObject({
    name: z.string().min(2),
    items: z.array(z.strictObject({ qty: z.number().max(3) })),
    mode: z.enum(['A', 'B']),
    code: z.string().regex(/^x+$/),
  }),
});

function map(body: unknown) {
  const result = schema.safeParse(body);
  if (result.success) throw new Error('expected failure');
  return fieldErrorsFromZod(result.error.issues, body);
}

describe('fieldErrorsFromZod', () => {
  it('maps issues to standard codes and envelope-root paths without echoing values', () => {
    const body = {
      query: 'other',
      params: { name: 'x', items: [{ qty: 'secret-value', extra: 1 }], code: 'yyy' },
      tenantId: 'tnt_x',
    };
    const errors = map(body);
    expect(errors.map(({ path, code }) => ({ path, code }))).toEqual([
      { path: 'query', code: 'INVALID_ENUM' },
      { path: 'params.name', code: 'TOO_SMALL' },
      { path: 'params.items[0].qty', code: 'INVALID_TYPE' },
      { path: 'params.items[0].extra', code: 'UNRECOGNIZED_KEY' },
      { path: 'params.mode', code: 'REQUIRED' },
      { path: 'params.code', code: 'INVALID_FORMAT' },
      { path: 'tenantId', code: 'UNRECOGNIZED_KEY' },
    ]);
    expect(JSON.stringify(errors)).not.toMatch(/secret-value|yyy|tnt_x/);
  });

  it('caps the list at 50 entries', () => {
    const many = z.strictObject({});
    const body = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${String(i)}`, i]));
    const result = many.safeParse(body);
    expect(result.success).toBe(false);
    expect(fieldErrorsFromZod(result.error?.issues ?? [], body)).toHaveLength(50);
  });
});

describe('formatPath', () => {
  it('uses dot and bracket notation', () => {
    expect(formatPath(['payload', 'items', 2, 'name'])).toBe('payload.items[2].name');
    expect(formatPath([])).toBe('');
    expect(formatPath([0])).toBe('[0]');
  });
});

describe('fieldErrorsFromZod with a prefix', () => {
  it('prefixes paths when a nested value was parsed on its own', () => {
    const payload = z.strictObject({ name: z.string(), items: z.array(z.number()) });
    const body = { items: [1, 'x'], extra: true };
    const result = payload.safeParse(body);
    if (result.success) throw new Error('expected failure');
    expect(fieldErrorsFromZod(result.error.issues, body, ['payload'])).toEqual([
      expect.objectContaining({ path: 'payload.name', code: 'REQUIRED' }),
      expect.objectContaining({ path: 'payload.items[1]', code: 'INVALID_TYPE' }),
      expect.objectContaining({ path: 'payload.extra', code: 'UNRECOGNIZED_KEY' }),
    ]);
  });
});
