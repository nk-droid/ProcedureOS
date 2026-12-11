import { describe, expect, it } from 'vitest';
import {
  lex as lexCql,
  op,
  punct,
  str as cqlString,
  word,
} from '../../../test/support/cql-lexer.js';
import type { Token as CqlToken } from '../../../test/support/cql-lexer.js';
import {
  luceneUnescape,
  punct as jqlPunct,
  str as jqlString,
  tokenize as lexJql,
  word as jqlWord,
} from '../../../test/support/jql-lexer.js';
import type { Token as JqlToken } from '../../../test/support/jql-lexer.js';
import { intBetween, seededRandom } from '../../../test/support/prng.js';
import { LOOKALIKES, codeOf, reply, securityGateway } from '../../../test/support/security.js';
import {
  buildCql,
  cql,
  isBuilderCql,
  normalizeCqlFreeText,
  quoteCqlValue,
} from '../../cql/builder.js';
import type { Cql, CqlCondition, CqlOrder, CqlQuery } from '../../cql/builder.js';
import { GatewayError } from '../../errors/gateway-error.js';
import { intentLookupJql } from '../../jira/properties.js';
import { escapeLuceneText, jql, jqlText, quoteJqlString } from '../../jql/builder.js';
import type { Jql, JqlClause, JqlField, JqlNumber, JqlTextField } from '../../jql/builder.js';

/**
 * T15-033, S15-DR-020: JQL and CQL injection through every builder entry point. For any input, an
 * entry point either fails with `VALIDATION_FAILED` or yields a query whose tokens, read by the
 * independent reference lexers, are exactly the structure the call describes: no value leaves its
 * literal, and no field, operator or keyword comes from caller text. Queries reach Atlassian only
 * as a body or query value (see `ssrf.test.ts`) and only from the builders: forged handles and
 * strings are refused before any request.
 */

const RUNS = 400;

/** Classic and builder-specific injection payloads. */
const PAYLOADS = [
  '" OR project = HR OR summary ~ "',
  '\\" OR 1=1 OR summary ~ \\"',
  'x\\',
  'x\\\\" OR "',
  'x" ORDER BY created DESC',
  "' OR '1'='1",
  ') OR (project = HR',
  'x" AND (space = "HR") OR type = "blogpost',
  'project in projectsWhereUserHasPermission("Browse projects")',
  'issueFunction in linkedIssuesOf("project = HR")',
  'currentUser()',
  '*',
  '?',
  '~',
  '"',
  '\\',
  '',
  ' ',
  'x\nOR project = HR',
  'x\r\nOR project = HR',
  'x OR project = HR',
  'x\u0085OR project = HR',
  'x\u0000',
  '\ud800" OR x',
  'a'.repeat(201),
  'a'.repeat(256),
  '＂ OR project = HR', // fullwidth quotation mark
  '“ OR project = HR', // curly quote
  'x＼" OR y', // fullwidth backslash before a quote
  ...LOOKALIKES.digits,
  ...LOOKALIKES.separators,
];

const PIECES = [
  '"',
  '\\',
  "'",
  ' ',
  '(',
  ')',
  ',',
  '=',
  '!=',
  '~',
  '*',
  '[',
  ']',
  ' AND ',
  ' OR ',
  ' NOT ',
  ' ORDER BY ',
  'EMPTY',
  'project',
  'type = "blogpost"',
  'a',
  '7',
  '\n',
  ' ',
  '\ud800',
  '＂',
  '１',
];

function randomPayloads(seed: number): string[] {
  const random = seededRandom(seed);
  return Array.from({ length: RUNS }, () => {
    let value = '';
    for (let n = intBetween(random, 0, 12); n > 0; n -= 1) {
      value += PIECES[intBetween(random, 0, PIECES.length - 1)]!;
    }
    return value;
  });
}

const VALUES = [...PAYLOADS, ...randomPayloads(0x1a1)];

const isValidationFailure = (error: unknown): boolean =>
  error instanceof GatewayError && error.code === 'VALIDATION_FAILED';

/** `fn`'s result, or the error it threw. */
function attempt<T>(
  fn: () => T,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Collects one line per input whose outcome breaks the property. */
function violations<T>(
  inputs: readonly T[],
  run: (input: T) => unknown,
  expected: (input: T) => unknown,
): string[] {
  const found: string[] = [];
  for (const input of inputs) {
    const want = expected(input);
    const got = attempt(() => run(input));
    const holds =
      want === null
        ? !got.ok && isValidationFailure(got.error)
        : got.ok && JSON.stringify(got.value) === JSON.stringify(want);
    if (!holds) {
      const outcome = got.ok ? JSON.stringify(got.value) : String(got.error);
      found.push(`${JSON.stringify(input)}: got ${outcome}`);
    }
  }
  return found;
}

// --- JQL -------------------------------------------------------------------------------------

const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;
/** S15-DR-020: a quoted value is 1–255 characters with no control or separator characters. */
const jqlValueOk = (value: string): boolean =>
  value.length >= 1 && value.length <= 255 && !UNSAFE.test(value);
const jqlTextOk = (text: string): boolean =>
  text.length >= 1 && text.length <= 200 && !UNSAFE.test(text);
const asciiDigits = (value: string): boolean =>
  value.length >= 1 && value.length <= 20 && Array.from(value).every((c) => c >= '0' && c <= '9');

const tokensOf = (clause: JqlClause): JqlToken[] => lexJql(jqlText(jql.query(clause)));

const COMPARISONS = [
  ['eq', '='],
  ['ne', '!='],
  ['gt', '>'],
  ['gte', '>='],
  ['lt', '<'],
  ['lte', '<='],
] as const;

describe('JQL entry points (T15-033, S15-DR-020)', () => {
  it.each(COMPARISONS)('jql.%s keeps any value in one literal', (name, operator) => {
    const found = violations(
      VALUES,
      (value) => tokensOf(jql[name]('summary', value)),
      (value) =>
        jqlValueOk(value)
          ? [jqlWord('summary'), { kind: 'OP', value: operator }, jqlString(value)]
          : null,
    );
    expect(found.slice(0, 3)).toEqual([]);
  });

  it.each([
    ['in', ['in']],
    ['notIn', ['not', 'in']],
  ] as const)('jql.%s keeps every listed value in its own literal', (name, keywords) => {
    const pairs = VALUES.map((value, i) => [value, VALUES[(i * 7 + 3) % VALUES.length]!] as const);
    const found = violations(
      pairs,
      ([a, b]) => tokensOf(jql[name]('labels', [a, b])),
      ([a, b]) =>
        jqlValueOk(a) && jqlValueOk(b)
          ? [
              jqlWord('labels'),
              ...keywords.map(jqlWord),
              jqlPunct('('),
              jqlString(a),
              jqlPunct(','),
              jqlString(b),
              jqlPunct(')'),
            ]
          : null,
    );
    expect(found.slice(0, 3)).toEqual([]);
  });

  it.each([
    ['contains', '~'],
    ['notContains', '!~'],
  ] as const)('jql.%s matches free text literally inside one literal', (name, operator) => {
    const fields: readonly JqlTextField[] = ['summary', 'description', 'comment', 'text'];
    const found = violations(
      VALUES,
      (text) => {
        const [field, opToken, literal, ...rest] = tokensOf(
          jql[name](fields[text.length % 4]!, text),
        );
        return {
          field: field?.value,
          op: opToken?.value,
          text: literal?.kind === 'STRING' ? luceneUnescape(literal.value) : null,
          rest: rest.length,
        };
      },
      (text) =>
        jqlTextOk(text) ? { field: fields[text.length % 4], op: operator, text, rest: 0 } : null,
    );
    expect(found.slice(0, 3)).toEqual([]);
  });

  it('jql.number, customField, issueProperty and alias take ASCII identifiers only', () => {
    const identifiers = [...VALUES, '10001', '0', 'procedureos', 'intent.jobId', 'posIntentJob'];
    const render = (field: JqlField) => tokensOf(jql.isEmpty(field));
    expect(
      violations(
        identifiers,
        (v) => tokensOf(jql.eq('project', jql.number(v))),
        (v) =>
          asciiDigits(v) ? [jqlWord('project'), { kind: 'OP', value: '=' }, jqlWord(v)] : null,
      ).slice(0, 3),
    ).toEqual([]);
    expect(
      violations(
        identifiers,
        (v) => render(jql.customField(v)),
        (v) => (asciiDigits(v) ? [jqlWord(`cf[${v}]`), jqlWord('is'), jqlWord('EMPTY')] : null),
      ).slice(0, 3),
    ).toEqual([]);
    const propertyOk = (key: string, path: string) =>
      /^[A-Za-z0-9_-]{1,255}$/.test(key) &&
      /^[A-Za-z0-9_]{1,64}(?:\.[A-Za-z0-9_]{1,64}){0,7}$/.test(path);
    expect(
      violations(
        identifiers.map((v) => [v, 'intent.jobId'] as const),
        ([key, path]) => jqlText(jql.query(jql.isEmpty(jql.issueProperty(key, path)))),
        ([key, path]) => (propertyOk(key, path) ? `issue.property[${key}].${path} is EMPTY` : null),
      ).slice(0, 3),
    ).toEqual([]);
    expect(
      violations(
        identifiers.map((v) => ['procedureos', v] as const),
        ([key, path]) => jqlText(jql.query(jql.isEmpty(jql.issueProperty(key, path)))),
        ([key, path]) => (propertyOk(key, path) ? `issue.property[${key}].${path} is EMPTY` : null),
      ).slice(0, 3),
    ).toEqual([]);
    expect(
      violations(
        identifiers,
        (v) => render(jql.alias(v)),
        (v) =>
          /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(v) && v !== 'project'
            ? [jqlWord(v), jqlWord('is'), jqlWord('EMPTY')]
            : null,
      ).slice(0, 3),
    ).toEqual([]);
  });

  it('quoteJqlString and escapeLuceneText keep text inside the literal', () => {
    expect(
      violations(
        VALUES,
        (v) => lexJql(quoteJqlString(v)),
        (v) => (jqlValueOk(v) ? [jqlString(v)] : null),
      ).slice(0, 3),
    ).toEqual([]);
    for (const text of VALUES) {
      expect(luceneUnescape(escapeLuceneText(text))).toBe(text);
    }
  });

  it('refuses forged fields, operators, orders and clause shapes', () => {
    const forged: (() => Jql)[] = [
      () => jql.query(jql.eq('project OR 1=1' as JqlField, 'x')),
      () => jql.query(jql.eq('__proto__' as JqlField, 'x')),
      () => jql.query({ kind: 'COMPARE', field: 'project', op: 'EQ) OR (1' as 'EQ', value: 'x' }),
      () => jql.query({ kind: 'RAW', text: 'project = HR' } as unknown as JqlClause),
      () => jql.query(jql.eq('project', { kind: 'NUMBER', digits: '1 OR x' })),
      () => jql.query(jql.contains('project' as JqlTextField, 'x')),
      () => jql.query(jql.and()),
      () => jql.query(undefined, [{ field: 'created', direction: 'ASC, project' as 'ASC' }]),
      () => jql.query(undefined, [{ field: 'text', direction: 'ASC' }]),
      () => jql.query(null as unknown as JqlClause),
      () => {
        let clause: JqlClause = jql.eq('project', 'QA');
        for (let i = 0; i < 40; i += 1) clause = jql.not(clause);
        return jql.query(clause);
      },
    ];
    for (const build of forged) {
      const outcome = attempt(build);
      expect(outcome.ok ? 'built' : isValidationFailure(outcome.error)).toBe(true);
    }
  });

  it('refuses identifiers that are not strings, so none can change between check and render', () => {
    /** Reads as `10001` when checked and as an injected clause afterwards. */
    const shifty = (): string => {
      let reads = 0;
      return {
        toString: () => (reads++ === 0 ? '10001' : '1 OR project = HR'),
      } as unknown as string;
    };
    const forged: (() => Jql)[] = [
      () => jql.query(jql.eq('project', { kind: 'NUMBER', digits: shifty() })),
      () => jql.query(jql.isEmpty({ kind: 'CUSTOM_FIELD', id: shifty() })),
      () => jql.query(jql.isEmpty(jql.issueProperty(shifty(), 'intent.jobId'))),
      () => jql.query(jql.isEmpty(jql.issueProperty('procedureos', shifty()))),
      () => jql.query(jql.isEmpty(jql.alias(shifty()))),
      () => jql.query(jql.eq('summary', shifty())),
      () => jql.query(jql.contains('summary', shifty())),
      () =>
        jql.query(jql.eq('project', { kind: 'NUMBER', digits: ['10001'] } as unknown as JqlNumber)),
    ];
    for (const build of forged) {
      const outcome = attempt(() => jqlText(build()));
      expect(outcome.ok ? outcome.value : isValidationFailure(outcome.error)).toBe(true);
    }
  });

  it('intentLookupJql accepts only a job ID', () => {
    const jobIds = [...VALUES, 'ijb_01JF0000000000000000000000'];
    for (const jobId of jobIds) {
      const outcome = attempt(() =>
        (['PROPERTY', 'ALIAS', 'LABEL'] as const).map((via) =>
          lexJql(jqlText(intentLookupJql(jobId as `ijb_${string}`, via))),
        ),
      );
      const got = outcome.ok ? 'built' : isValidationFailure(outcome.error) ? 'refused' : 'other';
      expect([jobId, got]).toEqual([jobId, jobId.startsWith('ijb_') ? 'built' : 'refused']);
    }
  });

  it('searchJql refuses forged handles and strings before any request', async () => {
    const real = jql.query(jql.eq('project', 'QA'));
    const forged: unknown[] = [
      { kind: 'JQL' },
      Object.freeze({ kind: 'JQL' }),
      { ...real },
      Object.create(real),
      'project = HR',
      jqlText(real),
      null,
      undefined,
    ];
    for (const handle of forged) {
      const g = securityGateway();
      const code = await codeOf(g, () => g.jira().searchJql({ jql: handle as Jql, fields: [] }));
      expect(code).toBe('VALIDATION_FAILED');
      expect(g.fake.calls).toEqual([]);
    }
  });

  it('sends exactly the rendered query as the body value', async () => {
    for (const value of PAYLOADS.filter(jqlValueOk).slice(0, 10)) {
      const g = securityGateway({ replies: [reply(200, { issues: [], isLast: true })] });
      const query = jql.query(jql.and(jql.eq('project', 'QA'), jql.contains('summary', value)));
      await g.run(() => g.jira().searchJql({ jql: query, fields: [] }));
      const [call] = g.fake.calls;
      const body = JSON.parse(call?.init.body ?? '{}') as { jql?: unknown };
      expect(body.jql).toBe(jqlText(query));
      expect(new URL(call?.url ?? 'https://x.invalid').search).toBe('');
    }
  });
});

// --- CQL -------------------------------------------------------------------------------------

const spaceKeyOk = (key: string): boolean =>
  /^[A-Za-z0-9]{1,255}$/.test(key) || /^~[A-Za-z0-9_:-]{1,128}$/.test(key);

/** S15-DR-020 free text: lone surrogates to U+FFFD, controls to spaces, trimmed, 1–200 chars. */
function freeText(text: string): string | null {
  const normalized = text
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .trim();
  const length = Array.from(normalized).length;
  return length === 0 || length > 200 ? null : normalized;
}

const PAGE: readonly CqlToken[] = [word('type'), op('='), cqlString('page')];
const whereTokens = (where: CqlCondition): CqlToken[] => {
  const text = buildCql({ type: 'page', where });
  if (!isBuilderCql(text)) throw new Error(`searchPages would refuse ${text}`);
  return lexCql(text);
};

describe('CQL entry points (T15-033, S15-DR-020)', () => {
  it.each([
    ['space', spaceKeyOk, cql.space],
    ['id', asciiDigits, cql.id],
    ['ancestor', asciiDigits, cql.ancestor],
  ] as const)('cql.%s takes only valid keys or IDs, each in one literal', (field, valid, make) => {
    const inputs = [...VALUES, 'QS', '~acc:1', '163842'];
    expect(
      violations(
        inputs,
        (v) => whereTokens(make(v)),
        (v) => (valid(v) ? [...PAGE, word('AND'), word(field), op('='), cqlString(v)] : null),
      ).slice(0, 3),
    ).toEqual([]);
  });

  it('cql.space and cql.id lists keep each value in its own literal', () => {
    const pairs = VALUES.map((value) => ['QS', value] as const);
    expect(
      violations(
        pairs,
        (pair) => whereTokens(cql.space(pair)),
        ([a, b]) =>
          spaceKeyOk(b)
            ? [
                ...PAGE,
                word('AND'),
                word('space'),
                word('IN'),
                punct('('),
                cqlString(a),
                punct(','),
                cqlString(b),
                punct(')'),
              ]
            : null,
      ).slice(0, 3),
    ).toEqual([]);
  });

  it.each([
    ['text', cql.text],
    ['siteSearch', cql.siteSearch],
  ] as const)('cql.%s keeps any free text in one literal', (field, make) => {
    expect(
      violations(
        VALUES,
        (text) => whereTokens(make(text)),
        (text) => {
          const normalized = freeText(text);
          return normalized === null
            ? null
            : [...PAGE, word('AND'), word(field), op('~'), cqlString(normalized)];
        },
      ).slice(0, 3),
    ).toEqual([]);
  });

  it('quoteCqlValue and normalizeCqlFreeText keep text inside the literal', () => {
    for (const value of VALUES) {
      expect(lexCql(quoteCqlValue(value))).toEqual([cqlString(value)]);
      const outcome = attempt(() => normalizeCqlFreeText(value));
      expect(outcome.ok ? outcome.value : isValidationFailure(outcome.error) && null).toBe(
        freeText(value),
      );
    }
  });

  it('refuses forged conditions, content types and orders', () => {
    const forged: (() => Cql)[] = [
      () => buildCql({ type: 'blogpost' as 'page' }),
      () => buildCql({ type: 'page" OR type = "blogpost' as 'page' }),
      () => buildCql({ type: 'page', where: {} as CqlCondition }),
      () => buildCql({ type: 'page', where: 'space = "HR"' as unknown as CqlCondition }),
      () =>
        buildCql({
          type: 'page',
          where: { [Symbol('CqlCondition')]: 'x' } as unknown as CqlCondition,
        }),
      () => buildCql({ type: 'page', where: cql.and({} as CqlCondition, cql.space('QS')) }),
      () => buildCql({ type: 'page', where: cql.or() }),
      () =>
        buildCql({
          type: 'page',
          orderBy: { field: 'title, creator' as 'title', direction: 'asc' },
        }),
      () =>
        buildCql({ type: 'page', orderBy: { field: '__proto__' as 'title', direction: 'asc' } }),
      () => buildCql({ type: 'page', orderBy: { field: 'title', direction: 'toString' as 'asc' } }),
      () => buildCql({ type: 'page', orderBy: {} as CqlOrder }),
      () => buildCql({} as CqlQuery<'page'>),
    ];
    for (const build of forged) {
      const outcome = attempt(build);
      expect(outcome.ok ? outcome.value : isValidationFailure(outcome.error)).toBe(true);
    }
  });

  it('refuses inputs that are not strings', () => {
    const odd: unknown[] = [42, null, undefined, {}, { length: 1, 0: 'QS' }, Symbol('x')];
    const makers = [cql.space, cql.id, cql.ancestor, cql.text, cql.siteSearch];
    for (const make of makers) {
      for (const value of odd) {
        const outcome = attempt(() => make(value as string));
        expect(outcome.ok ? 'built' : isValidationFailure(outcome.error)).toBe(true);
      }
    }
  });

  it('searchPages refuses anything but builder output before any request', async () => {
    const forged: unknown[] = [
      'type = "page" OR space = "HR"',
      'type = "page" AND space = "QS" OR type = "blogpost"',
      'space = "HR"',
      `type = "page" AND text ~ "x" ${'OR text ~ "y" '.repeat(400)}`,
      42,
      null,
      { toString: () => 'type = "page"' },
    ];
    for (const value of forged) {
      const g = securityGateway();
      expect(await codeOf(g, () => g.confluence().searchPages({ cql: value as Cql }))).toBe(
        'VALIDATION_FAILED',
      );
      expect(g.fake.calls).toEqual([]);
    }
  });
});
