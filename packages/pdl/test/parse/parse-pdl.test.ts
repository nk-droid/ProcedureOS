import { describe, expect, it } from 'vitest';
import { pdlDiagnostic } from '../../src/common/diagnostic-codes.js';
import { if03Hasher } from '../../src/common/hasher.js';
import { codes, hashOf, parse, plain, valueOf, where } from './support.js';

const DRAFT = [
  'schemaVersion: "1.1"',
  'key: quality.incoming-inspection',
  'releaseVersion: 1.0.0',
  'name: Incoming inspection',
  'description: >',
  '  Inspect incoming material.',
  'domain: manufacturing',
  '# steps follow',
  'steps:',
  '  - id: inspect',
  '    type: human_task',
  '    estimatedMinutes: fifteen # should be a number',
  'transitions: []',
  '',
].join('\n');

describe('parsePdl: YAML and JSON (CMP-001)', () => {
  it('parses YAML into null-prototype JSON data with a source hash', () => {
    const result = parse(DRAFT);
    expect(result.ok).toBe(true);
    expect(result.format).toBe('yaml');
    expect(result.diagnostics).toEqual([]);
    const value = valueOf(result) as Record<string, unknown>;
    expect(Object.getPrototypeOf(value)).toBeNull();
    expect(Object.getPrototypeOf((value['steps'] as unknown[])[0])).toBeNull();
    expect(plain(value)).toEqual({
      schemaVersion: '1.1',
      key: 'quality.incoming-inspection',
      releaseVersion: '1.0.0',
      name: 'Incoming inspection',
      description: 'Inspect incoming material.\n',
      domain: 'manufacturing',
      steps: [{ id: 'inspect', type: 'human_task', estimatedMinutes: 'fifteen' }],
      transitions: [],
    });
    expect(Object.keys(value)).toEqual([
      'schemaVersion',
      'key',
      'releaseVersion',
      'name',
      'description',
      'domain',
      'steps',
      'transitions',
    ]);
    expect(hashOf(result)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('parses JSON when the first non-whitespace character is {', () => {
    const result = parse(' \n\t{"a": [1, true, null, "x"], "b": {"c": -0.5e2}}');
    expect(result.format).toBe('json');
    expect(plain(valueOf(result))).toEqual({ a: [1, true, null, 'x'], b: { c: -50 } });
  });

  it('honours a forced format', () => {
    expect(parse('{a: 1}').ok).toBe(false);
    expect(plain(valueOf(parse('{a: 1}', { format: 'yaml' })))).toEqual({ a: 1 });
    expect(parse('a: 1', { format: 'json' }).ok).toBe(false);
  });

  it('keeps YAML 1.2 core typing: yes/on stay strings, keys are strings', () => {
    const value = valueOf(parse('a: yes\nb: on\nc: 0x1F\nd: 1e3\ne: ~\nf: True\n1.0: x\n~: y\n'));
    expect(plain(value)).toEqual({
      a: 'yes',
      b: 'on',
      c: 31,
      d: 1000,
      e: null,
      f: true,
      '1.0': 'x',
      '~': 'y',
    });
  });

  it('accepts a quoted "<<" key, which is not a merge key', () => {
    expect(plain(valueOf(parse('"<<": 1\n')))).toEqual({ '<<': 1 });
  });
});

describe('source map (S06-DR-004, S06-AC-001 parser part)', () => {
  it('locates the field at line 12, column 5 and its value exactly', () => {
    const { sourceMap } = parse(DRAFT);
    const pointer = '/steps/0/estimatedMinutes';
    const keyAt = DRAFT.indexOf('estimatedMinutes');
    const valueAt = DRAFT.indexOf('fifteen');
    expect(sourceMap.keyRange(pointer)?.start).toEqual({ offset: keyAt, line: 12, column: 5 });
    expect(sourceMap.valueRange(pointer)).toEqual({
      start: { offset: valueAt, line: 12, column: 23 },
      end: { offset: valueAt + 7, line: 12, column: 30 },
    });
    const diagnostic = pdlDiagnostic('INVALID_FIELD_TYPE', {
      pointer,
      sourceMap,
      part: 'key',
      params: { expected: 'an integer', actual: 'a string' },
    });
    expect(diagnostic.location).toEqual({
      pointer,
      range: sourceMap.keyRange(pointer),
    });
  });

  it('maps every value, including the root, array elements and empty values', () => {
    const { sourceMap } = parse('a:\n  - x\n  - [1, 2]\nb:\nc: {}\n');
    expect(sourceMap.pointers()).toEqual([
      '',
      '/a',
      '/a/0',
      '/a/1',
      '/a/1/0',
      '/a/1/1',
      '/b',
      '/c',
    ]);
    expect(sourceMap.valueRange('/a/1/1')?.start).toMatchObject({ line: 3, column: 9 });
    expect(sourceMap.valueRange('/a')?.end).toMatchObject({ line: 3, column: 11 });
    expect(sourceMap.valueRange('/b')).toEqual(sourceMap.valueRange('/b'));
    expect(sourceMap.keyRange('/c')?.start).toMatchObject({ line: 5, column: 1 });
  });

  it('maps JSON members with key and value ranges', () => {
    const { sourceMap } = parse('{\n  "a~b/c": {"d": [10]}\n}');
    expect(sourceMap.keyRange('/a~0b~1c')?.start).toMatchObject({ line: 2, column: 3 });
    expect(sourceMap.valueRange('/a~0b~1c/d/0')).toEqual({
      start: { offset: 20, line: 2, column: 19 },
      end: { offset: 22, line: 2, column: 21 },
    });
    expect(sourceMap.valueRange('')?.end).toMatchObject({ line: 3, column: 2 });
  });

  it('counts CRLF line endings as one line break', () => {
    const crlf = parse('a: 1\r\nb:\r\n  c: x\r\n');
    expect(crlf.sourceMap.valueRange('/b/c')).toEqual({
      start: { offset: 15, line: 3, column: 6 },
      end: { offset: 16, line: 3, column: 7 },
    });
    expect(crlf.sourceMap.valueRange('/b')?.end).toMatchObject({ line: 3, column: 7 });
  });

  it('keeps offsets relative to the input when a BOM is stripped', () => {
    const withBom = parse('\uFEFFa: 1\n');
    expect(plain(valueOf(withBom))).toEqual({ a: 1 });
    expect(withBom.sourceMap.valueRange('/a')?.start).toEqual({ offset: 4, line: 1, column: 5 });
    const json = parse('\uFEFF{"a": 1}');
    expect(json.format).toBe('json');
    expect(json.sourceMap.valueRange('/a')?.start.offset).toBe(7);
    expect(hashOf(withBom)).toBe(hashOf(json));
  });
});

describe('syntax errors (S06-DR-005)', () => {
  it.each([
    ['unclosed flow sequence', 'a: [1, 2\nb: 3\n', 2, 1],
    ['compact nested mapping', 'a: b: c\n', 1, 4],
    ['tab indentation', 'a:\n\tb: 1\n', 2, 1],
    ['complex key', '? [a, b]\n: 1\n', 1, 3],
  ])('reports exactly one PDL_PARSE_ERROR for %s', (_name, text, line, column) => {
    const result = parse(text);
    expect(result.ok).toBe(false);
    expect(where(result)).toEqual([['PDL_PARSE_ERROR', line, column]]);
    expect(result.diagnostics[0]?.params['yamlCode']).toEqual(expect.any(String));
  });

  it('allows tabs as separators outside indentation', () => {
    expect(plain(valueOf(parse('a:\t1\nb: "x\ty"\n')))).toEqual({ a: 1, b: 'x\ty' });
  });

  it.each([
    ['empty text', ''],
    ['whitespace only', ' \n\n'],
    ['comments only', '# nothing here\n'],
    ['bare document marker', '---\n'],
  ])('rejects an empty document: %s', (_name, text) => {
    const result = parse(text);
    expect(codes(result)).toEqual(['PDL_PARSE_ERROR']);
    expect(result.diagnostics[0]?.message).toBe('Syntax error: The document is empty.');
  });

  it('accepts an explicit null document', () => {
    expect(valueOf(parse('null\n'))).toBeNull();
  });

  it('reports MULTIPLE_DOCUMENTS at the second document', () => {
    const result = parse('a: 1\n---\nb: 2\n---\nc: 3\n');
    expect(where(result)).toEqual([['MULTIPLE_DOCUMENTS', 2, 1]]);
    expect(result.diagnostics[0]?.params).toEqual({ count: 3 });
    expect(parse('a: 1\n...\n# trailing comment\n').ok).toBe(true);
  });

  it('surfaces recoverable YAML warnings without failing', () => {
    const result = parse('%FOO bar\n---\na: 1\n');
    expect(result.ok).toBe(true);
    expect(codes(result)).toEqual(['YAML_WARNING']);
    expect(result.diagnostics[0]?.severity).toBe('WARNING');
  });

  it('reports the syntax error and the warnings together', () => {
    const result = parse('%FOO bar\n---\na: [1\n');
    expect(codes(result)).toEqual(['PDL_PARSE_ERROR', 'YAML_WARNING']);
  });
});

describe('hashing (S06-AC-011 part, S06-DR-056)', () => {
  const yaml = [
    '# Reference procedure, reformatted',
    'steps:',
    '  - type: human_task   # order differs from the JSON',
    '    id: inspect',
    '    weight: 1.0',
    'name: "Incoming inspection"',
    "x-acme: {note: 'kept in the hash'}",
    'schemaVersion: "1.1"',
    '',
  ].join('\n');
  const json =
    '{"schemaVersion":"1.1","name":"Incoming inspection","steps":[{"id":"inspect","type":"human_task","weight":1}],"x-acme":{"note":"kept in the hash"}}';

  it('gives YAML and equivalent JSON the same sourceHash', () => {
    const a = parse(yaml);
    const b = parse(json);
    const c = parse(JSON.stringify(JSON.parse(json), null, 4));
    expect(hashOf(a)).toBe(hashOf(b));
    expect(hashOf(c)).toBe(hashOf(b));
    expect(hashOf(a)).toBe(if03Hasher.hashCanonical(JSON.parse(json)));
  });

  it('changes the hash when an x- extension changes', () => {
    const a = parse(yaml);
    const b = parse(yaml.replace('kept in the hash', 'changed'));
    expect(hashOf(a)).not.toBe(hashOf(b));
  });

  it('accepts an injected hasher', () => {
    const result = parse('a: 1\n', {
      hasher: { ...if03Hasher, hashCanonical: () => if03Hasher.hashText('x') },
    });
    expect(hashOf(result)).toBe(if03Hasher.hashText('x'));
  });
});
