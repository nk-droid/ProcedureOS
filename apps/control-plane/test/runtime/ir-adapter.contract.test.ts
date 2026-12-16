import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sha256 } from '@procedureos/contracts';
import { compile } from '@procedureos/compiler';
import type { ResolutionEnvironment } from '@procedureos/compiler';
import { repoRoot } from '@procedureos/kernel/testing';
import { adaptIr } from '@procedureos/runtime-core';
import { describe, expect, it } from 'vitest';

/**
 * T10-008 contract: the S06 compiler (IF-21) compiles the reference procedure and the runtime
 * adapts the IR it emits. runtime-core may not import the compiler (R-DEP-03c), so the check lives
 * here: it also proves the runtime-core fixture `reference-ir.json` still matches what the
 * compiler emits, in everything the runtime reads. Until S19 publishes the reference package
 * (IF-43), the procedure is the SRS §8.5 stand-in in `reference-procedure.json`.
 */
const FIXTURES = join(repoRoot(), 'packages/runtime-core/test/fixtures');
const read = (name: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as unknown;
const HASH = `sha256:${'a'.repeat(64)}` as Sha256;

describe('IR adapter against the compiler (T10-008, IF-21)', () => {
  const { document, environment } = read('reference-procedure.json') as {
    document: Record<string, unknown>;
    environment: ResolutionEnvironment;
  };
  const output = compile({ text: JSON.stringify(document) }, environment, {
    purpose: 'DRAFT',
    features: [],
    strictness: 'STANDARD',
  });

  it('compiles the reference procedure without diagnostics and adapts its IR', () => {
    expect(output.diagnostics.map((d) => d.code)).toEqual([]);
    const adapted = adaptIr(output.ir, HASH);
    expect(adapted.ok ? [] : adapted.issues).toEqual([]);
    const ir = adapted.ok ? adapted.ir : null;
    const nodes = new Set(ir?.nodes.map((n) => n.id));
    for (const obligation of ir?.obligations ?? []) {
      expect(nodes.has(obligation.nodeId ?? '')).toBe(true);
    }
    expect(ir?.rules?.rules.map((r) => r.when.ast.k)).toEqual(['or', 'cmp', 'cmp', 'and']);
  });

  it('keeps the runtime-core fixture in step with the compiler output', () => {
    expect(adaptIr(output.ir, HASH)).toEqual(adaptIr(read('reference-ir.json'), HASH));
  });
});
