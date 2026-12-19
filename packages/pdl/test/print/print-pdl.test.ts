import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parsePdl, printPdl } from '../../src/index.js';

const PROCEDURES = fileURLToPath(
  new URL(
    '../../../industry-manufacturing/package/procedures/scoped-supplier-qualification/',
    import.meta.url,
  ),
);

/** What the database does to a document: the keys of every object in another order. */
function shuffled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shuffled);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
      .map(([key, child]) => [key, shuffled(child)]),
  );
}

function parsed(text: string) {
  const result = parsePdl(text);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

describe('printPdl', () => {
  const files = readdirSync(PROCEDURES).filter((name) => name.endsWith('.pdl.yaml'));

  it.each(files)('prints %s as text that parses back to the same document', (name) => {
    const source = parsed(readFileSync(PROCEDURES + name, 'utf8'));
    const text = printPdl(shuffled(source.value) as Record<string, unknown>);
    expect(parsed(text).sourceHash).toBe(source.sourceHash);
  });

  it('puts blocks and element keys in reading order, with citations and marks last', () => {
    const text = printPdl({
      steps: [
        {
          name: 'Collect identity',
          provenance: [{ clause: 'source-clause:id:SQ-3.1', grounding: 'QUOTE_VERIFIED' }],
          'x-pos-extraction': { status: 'PROPOSED', item: 'step:collectIdentity' },
          type: 'human_task',
          outcomes: ['COMPLETED'],
          id: 'collectIdentity',
        },
      ],
      key: 'a.procedure',
      name: 'A procedure',
      'x-note': { run: 1 },
      schemaVersion: '1.1',
    });
    expect(text).toBe(
      [
        "schemaVersion: '1.1'",
        'key: a.procedure',
        'name: A procedure',
        '',
        'steps:',
        '  - id: collectIdentity',
        '    type: human_task',
        '    name: Collect identity',
        '    outcomes: [ COMPLETED ]',
        '    provenance: [ { clause: source-clause:id:SQ-3.1, grounding: QUOTE_VERIFIED } ]',
        '    x-pos-extraction: { status: PROPOSED, item: step:collectIdentity }',
        'x-note: { run: 1 }',
        '',
      ].join('\n'),
    );
  });

  it('keeps unknown fields, multi-line text and strings that look like other types', () => {
    const document = {
      schemaVersion: '1.1',
      key: 'kept.fields',
      futureField: { kept: ['as', 'sent'], empty: {}, none: null, list: [] },
      description: 'First line.\nSecond line: with a colon.\n\n  Indented # not a comment',
      inputs: { on: { label: 'yes' }, count: { label: '42' }, when: { label: 'null' } },
    };
    expect(parsed(printPdl(document)).value).toEqual(document);
  });

  it('keeps a long mark on one line and never mistakes a value for it', () => {
    const run = { runId: 'exr_01MA6KGSR79JD5XAPT34A6BC5R', item: 'role:oneLine0', note: 'a, b: c' };
    const document = {
      schemaVersion: '1.1',
      key: 'one.line',
      name: 'oneLine0',
      roles: {
        buyer: {
          label: 'oneLine1',
          binding: 'role-mapping:procurement',
          'x-pos-extraction': { ...run, conditionText: `It applies when ${'x'.repeat(200)}` },
        },
      },
      'x-pos-extraction': run,
    };
    const text = printPdl(document);
    expect(parsed(text).value).toEqual(document);
    expect(text.split('\n').filter((line) => line.includes('x-pos-extraction:'))).toHaveLength(2);
    expect(text.split('\n')).toHaveLength(11);
  });

  it('writes out an object that is used twice instead of an alias, which the reader refuses', () => {
    const shared = {
      role: 'qualityReviewer',
      label: 'A label long enough that it is not one line.',
    };
    const document = { schemaVersion: '1.1', key: 'two.uses', a: shared, b: shared };
    expect(parsed(printPdl(document)).value).toEqual(document);
  });
});
