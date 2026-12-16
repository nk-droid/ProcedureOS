import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DiagnosticSchema,
  PDL_DIAGNOSTICS,
  docsAnchorFor,
  type DiagnosticDefinition,
} from '@procedureos/pdl';
import { describe, expect, it } from 'vitest';
import { COMPILER_DIAGNOSTICS, compile } from '../src/index.js';
import { compileDoc, ENVIRONMENT, OPTIONS, procedure, qualification } from './support.js';

type Item = Record<string, unknown>;
const SRC = join(import.meta.dirname, '..', 'src');
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });

const steps = () => procedure()['steps'] as Item[];
const edges = () => procedure()['transitions'] as Item[];
/** Broken variants covering every stage, for schema validation of emitted diagnostics. */
const FIXTURES: Record<string, Item | string> = {
  parse: '{"schemaVersion": "1.1", "key": ',
  schema: procedure({ steps: steps().map((s) => (s['id'] === 'held' ? { ...s, name: 7 } : s)) }),
  graph: procedure({
    steps: [...steps(), { id: 'orphan', type: 'end', name: 'Orphan', outcome: 'failure' }],
    transitions: [...edges(), { id: 't08', from: 'standard', to: 'nowhere' }],
  }),
  rules: procedure({
    decisionRules: {
      ...(procedure()['decisionRules'] as Item),
      otherwise: { route: 'STANDARD', permittedDispositions: ['QUALIFIED'] },
    },
  }),
  context: procedure({
    revalidationCheckpoints: [],
    contextFacts: {
      qualityContext: {
        ...(procedure()['contextFacts'] as { qualityContext: Item }).qualityContext,
        sources: ['portal'],
      },
    },
  }),
  obligations: qualification({
    transitions: (qualification()['transitions'] as Item[]).map((e) =>
      e['id'] === 't06' ? { ...e, to: 'enhanced' } : e,
    ),
  }),
};

describe('diagnostic catalogue (T06-029)', () => {
  const catalogue: [string, DiagnosticDefinition][] = [
    ...Object.entries(PDL_DIAGNOSTICS),
    ...Object.entries(COMPILER_DIAGNOSTICS),
  ];

  it('has one row per code, with message, requirement refs and a fix for every ERROR (S06-AC-019)', () => {
    const pdl = new Set(Object.keys(PDL_DIAGNOSTICS));
    expect(Object.keys(COMPILER_DIAGNOSTICS).filter((code) => pdl.has(code))).toEqual([]);
    const problems = catalogue.flatMap(([code, row]) => [
      ...(row.code === code && row.message.length > 0 ? [] : [`${code}: row`]),
      ...(row.severity === 'ERROR' && !row.fix ? [`${code}: no fix`] : []),
      ...(row.severity === 'ERROR' && row.suppressible ? [`${code}: suppressible`] : []),
      ...(row.severity === 'ERROR' && row.requirementRefs.length === 0 ? [`${code}: no refs`] : []),
    ]);
    expect(problems).toEqual([]);
  });

  it('emits every compiler code somewhere in the compiler', () => {
    const text = sources(SRC)
      .filter((path) => !path.endsWith('diagnostics.ts'))
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    const unused = Object.keys(COMPILER_DIAGNOSTICS).filter((code) => !text.includes(`'${code}'`));
    expect(unused).toEqual([]);
  });

  it('documents every code under its docs anchor in docs/COMPILER.md', () => {
    const doc = readFileSync(join(SRC, '..', '..', '..', 'docs', 'COMPILER.md'), 'utf8');
    const anchors = new Set(
      [...doc.matchAll(/^#{2,4} ([A-Z][A-Z0-9_]*)$/gm)].map(
        (m) => `#${(m[1] ?? '').toLowerCase()}`,
      ),
    );
    const codes = [...Object.keys(PDL_DIAGNOSTICS), ...Object.keys(COMPILER_DIAGNOSTICS)];
    const missing = codes.filter((code) => !anchors.has(docsAnchorFor(code).slice(16)));
    expect(missing).toEqual([]);
  });

  it('emits only schema-valid, catalogued diagnostics with docs anchors (S06-AC-019)', () => {
    const known = new Map(catalogue);
    const seen = new Set<string>();
    const problems: string[] = [];
    for (const [name, fixture] of Object.entries(FIXTURES)) {
      const text = typeof fixture === 'string' ? fixture : JSON.stringify(fixture);
      const output = compile({ text }, ENVIRONMENT, OPTIONS);
      if (output.diagnostics.length === 0) problems.push(`${name}: no diagnostics`);
      for (const d of output.diagnostics) {
        seen.add(d.code);
        const anchor = `docs/COMPILER.md#${d.code.toLowerCase()}`;
        if (!DiagnosticSchema.safeParse(d).success) problems.push(`${d.code}: schema`);
        if (!known.has(d.code)) problems.push(`${d.code}: not catalogued`);
        if (d.docsAnchor !== anchor) problems.push(`${d.code}: anchor`);
        if (d.severity === 'ERROR' && !d.suggestedFix?.description) problems.push(`${d.code}: fix`);
      }
      expect(output.semanticBoundaryNotice.messageKey).toBe('pos.compiler.semanticBoundary');
    }
    expect(problems).toEqual([]);
    expect(seen.size).toBeGreaterThanOrEqual(10);
    expect(compileDoc(procedure()).diagnostics).toEqual([]);
  });
});
