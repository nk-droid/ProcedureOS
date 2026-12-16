import { afterEach, describe, expect, it } from 'vitest';

/**
 * S06-DR-034: Zod must never compile schemas at runtime. Zod 4 reads `jitless` when a schema is
 * constructed and probes `Function` to detect eval support, so this file installs a sentinel on
 * the global `Function` before the package is first imported and checks that nothing calls it.
 */
const original = globalThis.Function;
const calls: string[] = [];

function installSentinel(): void {
  globalThis.Function = new Proxy(original, {
    construct(target, args: unknown[]) {
      calls.push('construct');
      return Reflect.construct(target, args) as object;
    },
    apply(target, thisArg: unknown, args: unknown[]) {
      calls.push('apply');
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });
}

afterEach(() => {
  globalThis.Function = original;
});

describe('jitless Zod (S06-DR-034)', () => {
  it('constructs no Function while loading the package and parsing with Zod', async () => {
    installSentinel();
    const pdl = await import('../../src/index.js');
    const { z } = await import('../../src/common/zod.js');
    const schema = z.strictObject({ id: z.string(), items: z.array(z.number()) });

    for (let i = 0; i < 3; i++) {
      expect(schema.safeParse({ id: 'a', items: [1, 2] }).success).toBe(true);
      expect(schema.safeParse({ id: 1 }).success).toBe(false);
    }
    for (let i = 0; i < 3; i++) {
      expect(pdl.PdlFragmentSchema.safeParse({ schemaVersion: '1.1', key: 'a.b' }).success).toBe(
        true,
      );
      expect(pdl.PdlDocumentSchema.safeParse({ schemaVersion: '1.0' }).success).toBe(false);
    }
    expect(calls).toEqual([]);
    expect(z.config().jitless).toBe(true);
    expect(pdl.PDL_SCHEMA_VERSIONS).toEqual(['1.1']);
  });
});
