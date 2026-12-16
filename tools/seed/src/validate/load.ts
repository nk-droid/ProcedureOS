import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DEMO_DOC, FIXTURE_ROOT, PACKAGE_CONTENT_ROOT } from '../paths.js';
import type { ContentFiles } from './cross-refs.js';

/** Files that may carry demo identifiers: fixtures, package content and the demo guide. */
export function loadContentFiles(root: string): ContentFiles {
  const files = new Map<string, string>();
  const add = (abs: string): void => {
    files.set(relative(root, abs).split(sep).join('/'), readFileSync(abs, 'utf8'));
  };
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else add(abs);
    }
  };
  walk(join(root, FIXTURE_ROOT));
  walk(join(root, PACKAGE_CONTENT_ROOT));
  if (existsSync(join(root, DEMO_DOC))) add(join(root, DEMO_DOC));
  return files;
}
