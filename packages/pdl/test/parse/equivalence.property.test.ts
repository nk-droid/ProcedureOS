import fc from 'fast-check';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { if03Hasher } from '../../src/common/hasher.js';
import { parsePdl } from '../../src/parse/parse-pdl.js';
import { parse, plain } from './support.js';

/**
 * Format independence (S06-AC-011 part): the same data written as YAML or JSON parses to the same
 * value and `sourceHash`. Robustness: no input string makes `parsePdl` throw.
 */
const RUNS = Number(process.env['POS_PROPERTY_RUNS'] ?? '2000');

/** JSON values whose keys the parser accepts (forbidden keys and `<<` are tested elsewhere). */
const document = fc
  .jsonValue({ maxDepth: 5, stringUnit: 'binary' })
  .filter((value) => !/"(__proto__|constructor|prototype|<<)":/.test(JSON.stringify(value)))
  .map((value) => ({ doc: value }));

describe('YAML ≡ JSON', () => {
  it('parses equal data and hashes in both formats', () => {
    fc.assert(
      fc.property(document, (value) => {
        const fromJson = parse(JSON.stringify(value, null, 1));
        const fromYaml = parse(stringify(value));
        expect(fromJson.format).toBe('json');
        expect(fromYaml.format).toBe('yaml');
        if (!fromJson.ok || !fromYaml.ok) throw new Error('both formats must parse');
        expect(plain(fromYaml.value)).toEqual(plain(fromJson.value));
        expect(fromYaml.sourceHash).toBe(fromJson.sourceHash);
        expect(fromJson.sourceHash).toBe(
          if03Hasher.hashCanonical(JSON.parse(JSON.stringify(value))),
        );
      }),
      { numRuns: RUNS },
    );
  });

  it('agrees with JSON.parse on generated JSON texts', () => {
    fc.assert(
      fc.property(document, fc.integer({ min: 0, max: 3 }), (value, indent) => {
        const text = JSON.stringify(value, null, indent);
        const result = parse(text, { format: 'json' });
        if (!result.ok) throw new Error('valid JSON must parse');
        expect(plain(result.value)).toEqual(JSON.parse(text));
      }),
      { numRuns: RUNS },
    );
  });
});

describe('robustness', () => {
  const fragments = fc.constantFrom(
    '{',
    '}',
    '[',
    ']',
    ':',
    ',',
    '"',
    "'",
    '-',
    '? ',
    '&a ',
    '*a',
    '!!str ',
    '<<',
    '\n',
    '\r\n',
    '\t',
    '  ',
    '#',
    '---\n',
    '...\n',
    '%YAML 1.2\n',
    '|',
    '>',
    '\\u',
    '\uD800',
    '__proto__',
    'a',
    '1',
    'true',
    'null',
    '.inf',
  );
  const noise = fc.array(fragments, { maxLength: 40 }).map((parts) => parts.join(''));

  it.each([
    ['arbitrary strings', fc.string({ unit: 'binary', maxLength: 200 })],
    ['YAML/JSON token soup', noise],
  ])('never throws on %s and always returns schema-valid diagnostics', (_name, input) => {
    fc.assert(
      fc.property(
        input,
        fc.constantFrom(undefined, 'json' as const, 'yaml' as const),
        (text, format) => {
          const result = parse(text, format === undefined ? {} : { format });
          expect(result.ok || result.diagnostics.length > 0).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('is deterministic: the same text gives the same result', () => {
    fc.assert(
      fc.property(noise, (text) => {
        const a = parsePdl(text);
        const b = parsePdl(text);
        expect(b.diagnostics).toEqual(a.diagnostics);
        expect(b.sourceMap.pointers()).toEqual(a.sourceMap.pointers());
      }),
      { numRuns: 500 },
    );
  });
});
