import { describe, expect, it } from 'vitest';
import { GatewayError } from '../errors/gateway-error.js';
import { JQL_MAX_DEPTH, JQL_MAX_LIST_VALUES, jql, jqlText, quoteJqlString } from './builder.js';
import type { Jql, JqlClause } from './builder.js';

const render = (where?: JqlClause, orderBy?: Parameters<typeof jql.query>[1]): string =>
  jqlText(jql.query(where, orderBy));

/** True when building fails with `VALIDATION_FAILED`. */
const failsValidation = (build: () => unknown): boolean => {
  try {
    build();
    return false;
  } catch (error) {
    return error instanceof GatewayError && error.code === 'VALIDATION_FAILED';
  }
};

/** Indexes of the builds that did not fail validation. */
const accepted = (builds: readonly (() => unknown)[]): number[] =>
  builds.flatMap((build, index) => (failsValidation(build) ? [] : [index]));

describe('jql builder rendering', () => {
  it('quotes strings and emits validated numbers bare', () => {
    expect(render(jql.eq('project', 'QA'))).toBe('project = "QA"');
    expect(render(jql.eq('id', jql.number('10001')))).toBe('id = 10001');
    expect(render(jql.in('id', [jql.number(10001), jql.number('10002')]))).toBe(
      'id in (10001, 10002)',
    );
    expect(render(jql.notIn('labels', ['a', 'b']))).toBe('labels not in ("a", "b")');
    expect(render(jql.gte('updated', '2026-12-10 12:00'))).toBe('updated >= "2026-12-10 12:00"');
    expect(render(jql.isEmpty('resolution'))).toBe('resolution is EMPTY');
    expect(render(jql.isNotEmpty('assignee'))).toBe('assignee is not EMPTY');
  });

  it('escapes quotes and backslashes inside literals', () => {
    expect(render(jql.eq('summary', 'say "hi" \\ bye'))).toBe('summary = "say \\"hi\\" \\\\ bye"');
    expect(quoteJqlString('" OR project = X')).toBe('"\\" OR project = X"');
    expect(quoteJqlString('AND')).toBe('"AND"');
  });

  it('escapes Lucene operators in free text so it matches literally', () => {
    // JQL literal "a\\+b\\*" is the Lucene query a\+b\*, i.e. the literal text "a+b*".
    expect(render(jql.contains('text', 'a+b*'))).toBe('text ~ "a\\\\+b\\\\*"');
    expect(render(jql.notContains('summary', 'x"y'))).toBe('summary !~ "x\\\\\\"y"');
  });

  it('renders custom fields, issue properties and aliases', () => {
    expect(render(jql.eq(jql.customField(10010), 'v'))).toBe('cf[10010] = "v"');
    expect(render(jql.eq(jql.issueProperty('procedureos', 'intent.jobId'), 'ijb_1'))).toBe(
      'issue.property[procedureos].intent.jobId = "ijb_1"',
    );
    expect(render(jql.eq(jql.alias('posIntentJob'), 'ijb_1'))).toBe('posIntentJob = "ijb_1"');
    expect(render(jql.contains(jql.customField('10020'), 'pump'))).toBe('cf[10020] ~ "pump"');
  });

  it('parenthesizes compound operands and NOT', () => {
    const a = jql.eq('project', 'A');
    const b = jql.eq('project', 'B');
    const c = jql.eq('status', 'Done');
    expect(render(jql.and(jql.or(a, b), c))).toBe(
      '(project = "A" OR project = "B") AND status = "Done"',
    );
    expect(render(jql.not(jql.or(a, b)))).toBe('NOT (project = "A" OR project = "B")');
    expect(render(jql.not(a))).toBe('NOT (project = "A")');
    expect(render(jql.and(a))).toBe('project = "A"');
  });

  it('appends ORDER BY', () => {
    expect(
      render(jql.eq('project', 'QA'), [{ field: 'updated', direction: 'DESC' }, { field: 'key' }]),
    ).toBe('project = "QA" ORDER BY updated DESC, key ASC');
    expect(render(undefined, [{ field: 'created' }])).toBe('ORDER BY created ASC');
  });
});

describe('jql builder validation', () => {
  it('rejects unsafe or out-of-range values', () => {
    const lineSeparator = String.fromCodePoint(0x2028);
    const loneSurrogate = String.fromCharCode(0xd800);
    expect(
      accepted([
        () => jql.query(jql.eq('summary', '')),
        () => jql.query(jql.eq('summary', 'x'.repeat(256))),
        () => jql.query(jql.eq('summary', 'line\nbreak')),
        () => jql.query(jql.eq('summary', `nul${String.fromCharCode(0)}`)),
        () => jql.query(jql.eq('summary', `sep${lineSeparator}`)),
        () => jql.query(jql.eq('summary', `lone ${loneSurrogate}`)),
        () => jql.query(jql.contains('text', 'x'.repeat(201))),
        () => jql.query(jql.contains('text', '')),
      ]),
    ).toEqual([]);
    expect(render(jql.contains('text', 'x'.repeat(200)))).toHaveLength(209);
  });

  it('rejects parts that are not strings, which could read differently when rendered', () => {
    const shifty = (): string => {
      let reads = 0;
      const value = { toString: () => (reads++ === 0 ? '10001' : '1 OR project = HR') };
      return value as unknown as string;
    };
    expect(
      accepted([
        () => jql.query(jql.eq('project', { kind: 'NUMBER', digits: shifty() })),
        () => jql.query(jql.eq('project', { kind: 'NUMBER', digits: ['1'] as unknown as string })),
        () => jql.query(jql.isEmpty({ kind: 'CUSTOM_FIELD', id: shifty() })),
        () => jql.query(jql.isEmpty(jql.issueProperty(shifty(), 'intent.jobId'))),
        () => jql.query(jql.isEmpty(jql.issueProperty('procedureos', shifty()))),
        () => jql.query(jql.isEmpty(jql.alias(shifty()))),
        () => jql.query(jql.eq('summary', shifty())),
        () => jql.query(jql.contains('summary', shifty())),
        () => quoteJqlString(shifty()),
      ]),
    ).toEqual([]);
  });

  it('rejects numbers that are not plain digit runs', () => {
    const fullWidthDigits = String.fromCharCode(0xff11, 0xff12);
    const bad = ['', '-1', '1.5', '1e3', '0x10', fullWidthDigits, '1 OR 1', '1'.repeat(21)];
    expect(
      accepted([
        ...bad.map((digits) => () => jql.query(jql.eq('id', jql.number(digits)))),
        () => jql.query(jql.eq('id', jql.number(1.5))),
        () => jql.query(jql.eq('id', jql.number(-3))),
      ]),
    ).toEqual([]);
  });

  it('rejects empty or oversized lists', () => {
    const tooMany = Array.from({ length: JQL_MAX_LIST_VALUES + 1 }, (_, i) => jql.number(i));
    expect(
      accepted([() => jql.query(jql.in('id', [])), () => jql.query(jql.in('id', tooMany))]),
    ).toEqual([]);
  });

  it('rejects field names outside the allow-list or constructors', () => {
    expect(
      accepted([
        () => jql.query(jql.eq('summary OR 1' as 'summary', 'x')),
        () => jql.query(jql.eq(jql.customField('10 OR 1'), 'x')),
        () => jql.query(jql.eq(jql.issueProperty('procedureos]', 'a'), 'x')),
        () => jql.query(jql.eq(jql.issueProperty('procedureos', 'a..b'), 'x')),
        () => jql.query(jql.eq(jql.alias('project'), 'x')),
        () => jql.query(jql.eq(jql.alias('pos alias'), 'x')),
        () => jql.query(jql.contains('project' as 'text', 'x')),
        () => jql.query(jql.contains(jql.alias('posIntentJob') as never, 'x')),
      ]),
    ).toEqual([]);
  });

  it('rejects forged operators, clause kinds and query handles', () => {
    expect(
      accepted([
        () => jql.query({ kind: 'COMPARE', field: 'id', op: 'OR' as 'EQ', value: 'x' }),
        () => jql.query({ kind: 'BOGUS' } as unknown as JqlClause),
        () => jql.query({ kind: 'AND' } as unknown as JqlClause),
        () => jql.query(jql.and()),
        () => jqlText({ kind: 'JQL' }),
        () => jqlText('project = X' as unknown as Jql),
      ]),
    ).toEqual([]);
  });

  it('rejects over-deep nesting, unsortable fields and empty queries', () => {
    let clause: JqlClause = jql.eq('project', 'A');
    for (let i = 0; i <= JQL_MAX_DEPTH; i += 1) clause = jql.not(clause);
    const project = jql.eq('project', 'A');
    expect(
      accepted([
        () => jql.query(clause),
        () => jql.query(project, [{ field: 'text' }]),
        () => jql.query(project, [{ field: 'key', direction: 'UP' as 'ASC' }]),
        () => jql.query(),
      ]),
    ).toEqual([]);
  });

  it('caps the rendered length', () => {
    const values = Array.from({ length: 100 }, (_, i) => `${'v'.repeat(200)}${String(i)}`);
    expect(accepted([() => jql.query(jql.in('labels', values))])).toEqual([]);
  });
});
