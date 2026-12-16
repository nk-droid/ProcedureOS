import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BUILTIN_FACT_SCHEMAS, FactSchemaV1, sha256Canonical } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';

/**
 * T05-005: `registry/builtin/*.json` is the published form of the built-in fact schemas the
 * registry materializes from `@procedureos/contracts`; the two never drift (S05-DR-046, -048).
 */
const DIR = join(import.meta.dirname, '../../src/modules/context/registry/builtin');

describe('built-in fact schema files', () => {
  it('exist for every built-in schema and nothing else', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
    expect(files.sort()).toEqual(
      BUILTIN_FACT_SCHEMAS.map((s) => `${s.ref.slice('schema:'.length)}.json`).sort(),
    );
  });

  it.each(BUILTIN_FACT_SCHEMAS.map((s) => [s.ref, s] as const))(
    '%s matches the contracts constant',
    (ref, schema) => {
      const file = join(DIR, `${ref.slice('schema:'.length)}.json`);
      const parsed = FactSchemaV1.parse(JSON.parse(readFileSync(file, 'utf8')));
      expect(parsed).toEqual(schema);
      expect(sha256Canonical(parsed)).toBe(sha256Canonical(schema));
    },
  );
});
