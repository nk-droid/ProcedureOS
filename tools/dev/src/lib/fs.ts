import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo', '.git', 'static']);

/** Recursively lists files under `dir` whose names match `pattern`. */
export function walk(dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries.sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full, pattern));
    else if (pattern.test(name)) out.push(full);
  }
  return out;
}

export function read(path: string): string {
  return readFileSync(path, 'utf8');
}

export function rel(path: string, from = repoRoot): string {
  return relative(from, path).split(sep).join('/');
}

/** True when this module is the process entry point (CLI mode). */
export function isMain(metaUrl: string): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === metaUrl;
}
