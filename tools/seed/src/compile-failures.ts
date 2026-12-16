import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { FIXTURE_ROOT } from './paths.js';

/**
 * Compile-failure drafts for the "diagnostic before the fix" beat (T19-009, thin). A fixture is a
 * one-line edit of the reference procedure; `compileFailureDraft` applies it so that the full
 * draft can be pasted into the procedure editor.
 */

const Fixture = z.looseObject({
  id: z.string().regex(/^CF-[A-Z-]+$/),
  procedure: z.string().min(1),
  edit: z.strictObject({ find: z.string().min(1), replace: z.string().min(1) }),
});

export function compileFailureDraft(root: string, id: string): string {
  if (!/^CF-[A-Z-]+$/.test(id)) throw new Error(`not a compile-failure key: ${id}`);
  const fixture = Fixture.parse(
    parse(readFileSync(join(root, FIXTURE_ROOT, 'compile-failures', `${id}.yaml`), 'utf8')),
  );
  const base = readFileSync(join(root, fixture.procedure), 'utf8');
  if (base.split(fixture.edit.find).length !== 2) {
    throw new Error(`${id}: the edit must match exactly once in ${fixture.procedure}`);
  }
  return base.replace(fixture.edit.find, () => fixture.edit.replace);
}
