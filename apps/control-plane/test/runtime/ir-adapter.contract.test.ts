import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sha256 } from '@procedureos/contracts';
import { compile } from '@procedureos/compiler';
import type { ResolutionEnvironment } from '@procedureos/compiler';
import { repoRoot } from '@procedureos/kernel/testing';
import { adaptIr } from '@procedureos/runtime-core';
import { describe, expect, it } from 'vitest';

/**
 * T10-008 contract: the S06 compiler (IF-21) compiles the S19 reference procedure v1.0.0 (IF-43)
 * and the runtime adapts the IR it emits. runtime-core may not import the compiler (R-DEP-03c) and
 * core code may not import the industry package (R-DEP-04), so the check lives here and reads the
 * procedure as text. It also proves the runtime-core fixture
 * `scoped-supplier-qualification-1.0.0.ir.json` still matches the compiler output in everything
 * the runtime reads. The compile environment is S19's (`test/package/support/compile-env.ts`),
 * captured in `scoped-supplier-qualification-1.0.0.env.json` with its anchor index as entries;
 * regenerate both fixtures from that module when the package changes.
 */
const FIXTURES = join(repoRoot(), 'packages/runtime-core/test/fixtures');
const PROCEDURE = join(
  repoRoot(),
  'packages/industry-manufacturing/package/procedures/scoped-supplier-qualification/1.0.0.pdl.yaml',
);
const read = (name: string): unknown =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as unknown;
const HASH = `sha256:${'a'.repeat(64)}` as Sha256;

function environment(): ResolutionEnvironment {
  const raw = read('scoped-supplier-qualification-1.0.0.env.json') as Omit<
    ResolutionEnvironment,
    'anchors'
  > & { anchors: [string, { snapshotId: string; length: number }][] | null };
  return { ...raw, anchors: raw.anchors === null ? null : new Map(raw.anchors) };
}

describe('IR adapter against the compiler (T10-008, IF-21, IF-43)', () => {
  const output = compile({ text: readFileSync(PROCEDURE, 'utf8') }, environment(), {
    purpose: 'PUBLICATION',
    features: [],
    strictness: 'PUBLICATION',
  });
  const adapted = adaptIr(output.ir, HASH);

  it('compiles the reference procedure without errors and adapts its IR', () => {
    expect(output.status).toBe('SUCCEEDED');
    expect(output.diagnostics.filter((d) => d.severity === 'ERROR')).toEqual([]);
    expect(adapted.ok ? [] : adapted.issues).toEqual([]);
    const ir = adapted.ok ? adapted.ir : null;
    const nodes = new Set(ir?.nodes.map((n) => n.id));
    expect(nodes.size).toBe(23);
    for (const obligation of ir?.obligations ?? []) {
      expect(nodes.has(obligation.nodeId ?? '')).toBe(true);
    }
    expect(ir?.rules?.evaluatedAt).toEqual(['evaluateQualityContext', 'reevaluateQualityContext']);
    expect(ir?.rules?.rules.map((r) => [r.onTrue.route, r.onUnknown?.route])).toEqual([
      ['CONTEXT_REVIEW', 'CONTEXT_REVIEW'],
      ['HOLD', 'CONTEXT_REVIEW'],
      ['ENHANCED', 'CONTEXT_REVIEW'],
      ['STANDARD', 'CONTEXT_REVIEW'],
    ]);
    expect(ir?.nodes.find((n) => n.id === 'resolveScope')?.checks).toHaveLength(1);
    expect(ir?.nodes.find((n) => n.id === 'recordQualificationDecision')?.controlledAction).toBe(
      'QUALIFICATION_DECISION',
    );
  });

  it('keeps the runtime-core fixture in step with the compiler output', () => {
    expect(adapted).toEqual(adaptIr(read('scoped-supplier-qualification-1.0.0.ir.json'), HASH));
  });
});

/** The small SRS §8.5 procedure the runtime-core unit tests use must stay compilable too. */
describe('the runtime-core unit fixture', () => {
  it('still compiles and matches its IR fixture', () => {
    const { document, environment: env } = read('reference-procedure.json') as {
      document: Record<string, unknown>;
      environment: ResolutionEnvironment;
    };
    const output = compile({ text: JSON.stringify(document) }, env, {
      purpose: 'DRAFT',
      features: [],
      strictness: 'STANDARD',
    });
    expect(output.diagnostics.map((d) => d.code)).toEqual([]);
    expect(adaptIr(output.ir, HASH)).toEqual(adaptIr(read('reference-ir.json'), HASH));
  });
});
