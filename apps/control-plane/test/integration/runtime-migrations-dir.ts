import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '@procedureos/kernel/testing';

/**
 * The migrations renumbered contiguously into a temporary directory. The runtime migration's
 * number was allotted ahead of migrations other tracks are still landing, and the runner rejects
 * gaps; once the sequence is contiguous this copies it unchanged.
 */
export function contiguousMigrations(): string {
  const source = join(repoRoot(), 'apps/control-plane/migrations');
  const dir = mkdtempSync(join(tmpdir(), 'pos-runtime-migrations-'));
  const files = readdirSync(source)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort();
  files.forEach((file, i) => {
    const renumbered = `${String(i + 1).padStart(4, '0')}${file.slice(4)}`;
    copyFileSync(join(source, file), join(dir, renumbered));
  });
  return dir;
}
