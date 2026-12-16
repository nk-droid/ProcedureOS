import { builtinModules } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as Pdl from '../../src/index.js';
import { buildBrowserBundle, type BrowserBundle } from '../support/browser-bundle.js';

/** S06-DR-073: the package bundles for browsers with no Node built-ins and no code evaluation. */
const NODE_BUILTINS = new Set(builtinModules);
let bundle: BrowserBundle;

beforeAll(async () => {
  bundle = await buildBrowserBundle(new URL('../../src/index.ts', import.meta.url));
}, 60_000);

describe('browser bundle (S06-DR-073)', () => {
  it('inlines no Node built-in module', () => {
    const builtins = bundle.inputs.filter(
      (input) => input.startsWith('node:') || NODE_BUILTINS.has(input),
    );
    expect(builtins).toEqual([]);
    expect(bundle.inputs.some((input) => input.includes('zod'))).toBe(true);
  });

  it('contains no eval or Function constructor call tokens (S06-AC-048 precondition)', () => {
    expect(bundle.code).not.toMatch(/\beval\s*\(|\bFunction\s*\(|\bnew\s+Function\b/);
  });

  it('loads as an ES module', async () => {
    const pdl = await bundle.load<typeof Pdl>();
    expect(pdl.PDL_SCHEMA_VERSIONS).toEqual(['1.1']);
  });
});
