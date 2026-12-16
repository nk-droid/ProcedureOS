import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compile,
  ProcedureIRSchema,
  verifyArtifactHashes,
  type ArtifactHashes,
  type CompileOutput,
} from '../../src/index.js';
import { compileDoc, ENVIRONMENT, OPTIONS, procedure, qualification } from '../support.js';

type Item = Record<string, unknown>;

/** Block-style YAML for JSON data (strings double-quoted), with a comment. */
function toYaml(value: unknown, indent = ''): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return ' []';
    return value.map((item) => `\n${indent}-${toYaml(item, `${indent}  `)}`).join('');
  }
  if (typeof value === 'object' && value !== null) {
    const keys = Object.keys(value).reverse();
    if (keys.length === 0) return ' {}';
    return keys
      .map(
        (key) => `\n${indent}${JSON.stringify(key)}:${toYaml((value as Item)[key], `${indent}  `)}`,
      )
      .join('');
  }
  return ` ${JSON.stringify(value)}`;
}

const sealed = (output: CompileOutput): ArtifactHashes => {
  const { sourceHash, semanticHash, lockfileHash, irHash, artifactHash } = output.hashes;
  if (!sourceHash || !semanticHash || !lockfileHash || !irHash || !artifactHash) {
    throw new Error('no IR');
  }
  return { sourceHash, semanticHash, lockfileHash, irHash, artifactHash };
};

describe('canonical IR (T06-030)', () => {
  it('emits a schema-valid IR for valid procedures and none on errors', () => {
    for (const document of [procedure(), qualification()]) {
      const output = compileDoc(document);
      expect(output.status).toBe('SUCCEEDED');
      expect(ProcedureIRSchema.safeParse(output.ir).success).toBe(true);
    }
    const failed = compileDoc(procedure({ steps: [] }));
    expect(failed.ir).toBeNull();
    expect(failed.hashes.irHash).toBeNull();
  });

  it('normalizes the reference procedure into sorted, defaulted sections', () => {
    const ir = compileDoc(qualification()).ir;
    expect(ir?.nodes.map((node) => node.id)).toEqual([
      'collectContainment',
      'enhanced',
      'held',
      'review',
      'route',
      'standard',
      'start',
      'triage',
    ]);
    expect(ir?.graph).toMatchObject({
      entry: 'start',
      terminals: { success: ['enhanced', 'standard'], exception: ['held', 'review'] },
    });
    expect(
      ir?.decisionRules?.rules.map((rule) => [rule.id, rule.outcomes.TRUE.routeClass]),
    ).toEqual([
      ['unresolvedContext', 'REVIEW'],
      ['nonWaivableQualityBlock', 'HOLD'],
      ['applicableQualityRisk', 'PROCEED'],
      ['verifiedOrdinaryContext', 'PROCEED'],
    ]);
    expect(ir?.obligations[0]).toMatchObject({
      id: 'containment',
      applicability: { kind: 'ACTIVATED_BY_RULE', activatedBy: ['applicableQualityRisk'] },
      lifecycle: 'EXECUTION_GATE',
    });
    expect(ir?.evidenceRequirements[0]).toMatchObject({
      id: 'collectContainment:evidence:scoped-containment@1.0.0',
      requiredWhen: { kind: 'OBLIGATION_ACTIVE', obligation: 'containment' },
      minItems: 1,
    });
    expect(ir?.edges.find((edge) => edge.id === 't01')).toMatchObject({ on: 'NEXT', priority: 0 });
    expect(ir?.checkpoints).toEqual([{ kind: 'RUN_START', nodes: [] }]);
    expect(ir?.labels.defaults['nodes.start.name']).toBe('Start');
    expect(ir?.dependencies.refs.map((ref) => ref.origin)).toEqual([
      'INLINE',
      'REGISTRY',
      'REGISTRY',
    ]);
  });

  it('hashes identically across runs and processes (S06-AC-010)', () => {
    const runs = [1, 2, 3].map(() => compileDoc(qualification()).hashes);
    expect(new Set(runs.map((h) => JSON.stringify(h))).size).toBe(1);
    const script = join(import.meta.dirname, 'print-hashes.ts');
    const processes = [1, 2, 3].map(() =>
      execFileSync(process.execPath, ['--import', 'tsx', script], { encoding: 'utf8' }),
    );
    for (const printed of processes) expect(JSON.parse(printed)).toEqual(runs[0]);
  }, 60_000);

  it('keeps sourceHash and irHash across reformatting; a label edit keeps semanticHash (S06-AC-011)', () => {
    const document = qualification();
    const json = compileDoc(document);
    const yaml = compile(
      { text: `# reformatted as YAML${toYaml(document)}\n` },
      ENVIRONMENT,
      OPTIONS,
    );
    const spaced = compile({ text: JSON.stringify(document, null, 7) }, ENVIRONMENT, OPTIONS);
    for (const other of [yaml, spaced]) {
      expect(other.hashes.sourceHash).toBe(json.hashes.sourceHash);
      expect(other.hashes.irHash).toBe(json.hashes.irHash);
    }
    const renamed = compileDoc(
      qualification({
        steps: (document['steps'] as Item[]).map((step) =>
          step['id'] === 'triage' ? { ...step, name: 'Criticality triage' } : step,
        ),
      }),
    );
    expect(renamed.hashes.semanticHash).toBe(json.hashes.semanticHash);
    expect(renamed.hashes.irHash).not.toBe(json.hashes.irHash);
    const draft = compile({ text: JSON.stringify(document) }, ENVIRONMENT, {
      ...OPTIONS,
      purpose: 'PUBLICATION',
    });
    expect(draft.hashes.irHash).toBe(json.hashes.irHash);
  });

  it('verifies recorded hashes and detects tampering', () => {
    const output = compileDoc(qualification());
    const ir = output.ir;
    if (ir === null) throw new Error('no IR');
    const hashes = sealed(output);
    expect(verifyArtifactHashes({ ir, lockfile: ir.dependencies, hashes })).toEqual({
      valid: true,
    });
    const edges = ir.edges.map((edge) => (edge.id === 't02' ? { ...edge, priority: 99 } : edge));
    expect(
      verifyArtifactHashes({ ir: { ...ir, edges }, lockfile: ir.dependencies, hashes }),
    ).toEqual({
      valid: false,
      reason: 'irHash mismatch',
    });
    const lockfile = { ...ir.dependencies, refs: [] };
    expect(verifyArtifactHashes({ ir, lockfile, hashes })).toEqual({
      valid: false,
      reason: 'lockfileHash mismatch',
    });
  });
});
