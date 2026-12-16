import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { compile } from '@procedureos/compiler';
import { procedureText, PUBLICATION_OPTIONS, referenceEnvironment } from './support/compile-env.js';

/**
 * T19-009 (thin): the compile-failure fixtures for the demo beat "diagnostic before the fix".
 * Each is a one-line edit of v1.0.0 that fails with its declared ERROR codes at their paths and
 * carries a suggested fix; undoing the edit gives the zero-error compile again.
 */

type Fixture = {
  id: string;
  edit: { find: string; replace: string };
  expect: {
    status: string;
    errors: { code: string; pointer: string }[];
    suggestedFix: string;
  };
};

const DIR = fileURLToPath(
  new URL('../../../../fixtures/manufacturing/compile-failures/', import.meta.url),
);
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith('.yaml'))
  .sort()
  .map((f) => parse(readFileSync(DIR + f, 'utf8')) as Fixture);

const compileText = (text: string) =>
  compile({ text }, referenceEnvironment(), PUBLICATION_OPTIONS);

describe('compile-failure fixtures (T19-009)', () => {
  it('has the two demo fixtures', () => {
    expect(fixtures.map((f) => f.id)).toEqual([
      'CF-UNAUTHORIZED-SUCCESS-PATH',
      'CF-UNREACHABLE-UNKNOWN',
    ]);
  });

  describe.each(fixtures)('$id', (fixture) => {
    const base = procedureText();
    const broken = base.replace(fixture.edit.find, fixture.edit.replace);

    it('edits exactly one place of v1.0.0', () => {
      expect(base.split(fixture.edit.find)).toHaveLength(2);
      expect(broken).not.toBe(base);
    });

    it('fails with the declared errors at their paths and a suggested fix', () => {
      const out = compileText(broken);
      expect(out.status).toBe(fixture.expect.status);
      expect(out.ir).toBeNull();
      const errors = out.diagnostics.filter((d) => d.severity === 'ERROR');
      expect(errors.map((d) => ({ code: d.code, pointer: d.location.pointer }))).toEqual(
        expect.arrayContaining(fixture.expect.errors),
      );
      // Duplicates (one per activation edge) are the same finding.
      const distinct = new Set(errors.map((d) => `${d.code} ${d.location.pointer}`));
      expect(distinct).toEqual(new Set(fixture.expect.errors.map((e) => `${e.code} ${e.pointer}`)));
      const first = errors[0];
      expect(first?.code).toBe(fixture.expect.errors[0]?.code);
      expect(first?.suggestedFix?.description).toBe(fixture.expect.suggestedFix);
    });

    it('compiles again with zero errors once the edit is undone', () => {
      const fixed = broken.replace(fixture.edit.replace, fixture.edit.find);
      const out = compileText(fixed);
      expect(out.status).toBe('SUCCEEDED');
      expect(out.diagnostics.filter((d) => d.severity === 'ERROR')).toEqual([]);
    });
  });
});
