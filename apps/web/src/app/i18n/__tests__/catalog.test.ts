import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compileCatalog } from '../../../../vite-plugins/messages.js';

/*
 * Catalog lint (S17-DR-062): keys follow `pos.<area>.<key>`, every key is referenced by UI code and
 * every referenced key exists. Server-owned prefixes are resolved from response codes at run time,
 * so they are exempt from the "unused" check.
 */

const SRC = fileURLToPath(new URL('../../..', import.meta.url));
const CATALOG_FILE = join(SRC, 'i18n', 'messages', 'en.json');
const KEY_PATTERN = /^pos\.[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/;
// `pos.iam.` and `pos.tenant.`: S03 rejection message keys (e.g. `pos.iam.lastAdmin`).
const SERVER_PREFIXES = [
  'pos.error.',
  'pos.validation.',
  'pos.remediation.',
  'pos.authz.',
  'pos.iam.',
  'pos.tenant.',
];
const KEY_LITERAL = /["'](pos\.[A-Za-z0-9_.]+)["']/g;

const source = readFileSync(CATALOG_FILE, 'utf8');
const catalog = JSON.parse(source) as Record<string, string>;
const keys = Object.keys(catalog);

function uiSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : uiSourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const referenced = new Set(
  uiSourceFiles(SRC).flatMap((file) =>
    Array.from(readFileSync(file, 'utf8').matchAll(KEY_LITERAL), (match) => match[1] ?? ''),
  ),
);

describe('en message catalog', () => {
  it('uses pos.<area>.<key> identifiers', () => {
    expect(keys.filter((key) => !KEY_PATTERN.test(key))).toStrictEqual([]);
  });

  it('is sorted, so merges stay reviewable', () => {
    expect(keys).toStrictEqual(keys.toSorted((a, b) => a.localeCompare(b, 'en')));
  });

  it('compiles every message', () => {
    expect(Object.keys(compileCatalog(source, CATALOG_FILE))).toStrictEqual(keys);
  });

  it('has no unused UI keys', () => {
    const unused = keys.filter(
      (key) => !referenced.has(key) && !SERVER_PREFIXES.some((prefix) => key.startsWith(prefix)),
    );
    expect(unused).toStrictEqual([]);
  });

  it('defines every key the UI references', () => {
    expect([...referenced].filter((key) => !(key in catalog))).toStrictEqual([]);
  });
});
