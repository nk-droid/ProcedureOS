import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { pdlHasher } from '../../src/common/hasher.js';
import type * as Pdl from '../../src/index.js';
import { buildBrowserBundle } from '../support/browser-bundle.js';

/**
 * S06-DR-073 / T06-003: the browser bundle (dependencies inlined, platform browser) hashes exactly
 * like the Node build on the RFC 8785 vectors and on generated values.
 */
const VECTORS = new URL('../../../contracts/test/fixtures/rfc8785/input/', import.meta.url);
let browser: typeof Pdl;

beforeAll(async () => {
  const bundle = await buildBrowserBundle(new URL('../../src/index.ts', import.meta.url));
  browser = await bundle.load<typeof Pdl>();
}, 60_000);

describe('Node and browser hashing parity', () => {
  it('is a separate module instance', () => {
    expect(browser.pdlHasher).not.toBe(pdlHasher);
  });

  it('agrees on every RFC 8785 vector', () => {
    for (const file of readdirSync(VECTORS)) {
      const input: unknown = JSON.parse(readFileSync(new URL(file, VECTORS), 'utf8'));
      expect(browser.pdlHasher.canonicalize(input)).toBe(pdlHasher.canonicalize(input));
      expect(browser.pdlHasher.hashCanonical(input)).toBe(pdlHasher.hashCanonical(input));
    }
  });

  it('agrees on 10,000 generated values', () => {
    fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 6, stringUnit: 'binary' }), (value) => {
        expect(browser.pdlHasher.hashCanonical(value)).toBe(pdlHasher.hashCanonical(value));
      }),
      { numRuns: 10_000 },
    );
  });
});
