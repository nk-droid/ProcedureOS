import { describe, expect, it } from 'vitest';
import type { FormDefinition, FormField } from '@procedureos/contracts/work';
import { compareDecimal, validateForm } from './form-validate.js';
import type { FormExpressionEvaluator } from './form-validate.js';
import { HumanPolicyError } from './policy-error.js';

const field = (overrides: Partial<FormField> & Pick<FormField, 'key' | 'type'>): FormField => ({
  labelKey: `pos.form.${overrides.key}`,
  labelDefault: overrides.key,
  required: false,
  sensitivity: 'INTERNAL',
  ...overrides,
});
const form = (fields: FormField[], asserts?: FormDefinition['asserts']): FormDefinition => ({
  schemaVersion: '1',
  fields,
  ...(asserts === undefined ? {} : { asserts }),
});
const env = { variables: {} };

/** `riskLevel == 'high'` and `x > 3` style tests, as a function of the values. */
const evaluator: FormExpressionEvaluator = {
  evaluate: (expression, { values }) =>
    expression === "riskLevel == 'high'"
      ? values['riskLevel'] === 'high'
      : expression === 'always-false'
        ? false
        : true,
};

const errorsOf = (result: ReturnType<typeof validateForm>) =>
  result.ok ? [] : result.errors.map((e) => [e.path, e.code]);

describe('required and unknown fields (S11-AC-008)', () => {
  const definition = form([
    field({ key: 'supplierRegistrationId', type: 'STRING', required: true }),
    field({ key: 'notes', type: 'TEXT' }),
  ]);

  it('reports a missing required field by path with code REQUIRED', () => {
    const result = validateForm({ notes: 'x' }, definition, env);
    expect(errorsOf(result)).toEqual([['supplierRegistrationId', 'REQUIRED']]);
  });

  it('treats null and the empty string as missing', () => {
    for (const value of [null, '', undefined]) {
      expect(errorsOf(validateForm({ supplierRegistrationId: value }, definition, env))).toEqual([
        ['supplierRegistrationId', 'REQUIRED'],
      ]);
    }
  });

  it('refuses a key that is not a field and never echoes values', () => {
    const result = validateForm(
      { supplierRegistrationId: 'S-1', secret: 'hunter2' },
      definition,
      env,
    );
    expect(errorsOf(result)).toEqual([['secret', 'UNRECOGNIZED_KEY']]);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('accepts a complete submission and returns the accepted values', () => {
    expect(validateForm({ supplierRegistrationId: 'S-1' }, definition, env)).toEqual({
      ok: true,
      values: { supplierRegistrationId: 'S-1' },
    });
  });
});

describe('visibility (S11-AC-009)', () => {
  const definition = form([
    field({
      key: 'riskLevel',
      type: 'ENUM',
      required: true,
      constraints: { values: ['low', 'high'] },
    }),
    field({
      key: 'containmentPlan',
      type: 'TEXT',
      required: true,
      visibleWhen: "riskLevel == 'high'",
    }),
  ]);
  const withEvaluator = { variables: {}, evaluator };

  it('refuses a hidden field that is submitted', () => {
    const result = validateForm(
      { riskLevel: 'low', containmentPlan: 'x' },
      definition,
      withEvaluator,
    );
    expect(errorsOf(result)).toEqual([['containmentPlan', 'CUSTOM:FIELD_NOT_VISIBLE']]);
  });

  it('does not require a hidden field, and requires a visible one', () => {
    expect(validateForm({ riskLevel: 'low' }, definition, withEvaluator).ok).toBe(true);
    expect(errorsOf(validateForm({ riskLevel: 'high' }, definition, withEvaluator))).toEqual([
      ['containmentPlan', 'REQUIRED'],
    ]);
  });

  it('fails closed when a form needs an evaluator and none is bound', () => {
    expect(() => validateForm({ riskLevel: 'low' }, definition, env)).toThrow(HumanPolicyError);
  });
});

describe('typed constraints (S11-AC-010)', () => {
  const definition = form([
    field({ key: 'score', type: 'DECIMAL', constraints: { min: '0', max: '100' } }),
    field({ key: 'grade', type: 'ENUM', constraints: { values: ['A', 'B'] } }),
    field({ key: 'lot', type: 'STRING', constraints: { pattern: '^L-\\d{4}$' } }),
    field({ key: 'sampled', type: 'DATE', constraints: { min: '2026-01-01' } }),
    field({ key: 'count', type: 'INTEGER', constraints: { min: '1', max: '10' } }),
    field({ key: 'tags', type: 'MULTI_ENUM', constraints: { values: ['x', 'y'], maxItems: 1 } }),
    field({ key: 'at', type: 'DATETIME_UTC' }),
    field({ key: 'owner', type: 'ACCOUNT' }),
    field({ key: 'issue', type: 'JIRA_ISSUE_REF' }),
    field({ key: 'ok', type: 'BOOLEAN' }),
  ]);

  it('accepts valid values of every type', () => {
    const values = {
      score: '99.5',
      grade: 'A',
      lot: 'L-0001',
      sampled: '2026-02-03',
      count: 10,
      tags: ['x'],
      at: '2026-12-10T12:00:00.000Z',
      owner: 'account-1',
      issue: 'QA-12',
      ok: false,
    };
    expect(validateForm(values, definition, env)).toEqual({ ok: true, values });
  });

  it('returns one stable error per violation', () => {
    const result = validateForm(
      {
        score: '100.01',
        grade: 'C',
        lot: 'bad',
        sampled: '2025-12-31',
        count: 0,
        tags: ['x', 'y'],
        at: 'yesterday',
        owner: 'not ok',
        issue: 'qa-1',
        ok: 'yes',
      },
      definition,
      env,
    );
    expect(errorsOf(result)).toEqual([
      ['score', 'CUSTOM:OUT_OF_RANGE'],
      ['grade', 'CUSTOM:NOT_IN_ENUM'],
      ['lot', 'CUSTOM:PATTERN_MISMATCH'],
      ['sampled', 'CUSTOM:OUT_OF_RANGE'],
      ['count', 'CUSTOM:OUT_OF_RANGE'],
      ['tags', 'TOO_BIG'],
      ['at', 'CUSTOM:TYPE_MISMATCH'],
      ['owner', 'CUSTOM:TYPE_MISMATCH'],
      ['issue', 'CUSTOM:TYPE_MISMATCH'],
      ['ok', 'CUSTOM:TYPE_MISMATCH'],
    ]);
  });

  it('refuses a calendar-impossible date and a number where a decimal string belongs', () => {
    expect(errorsOf(validateForm({ sampled: '2026-02-30' }, definition, env))).toEqual([
      ['sampled', 'CUSTOM:TYPE_MISMATCH'],
    ]);
    expect(errorsOf(validateForm({ score: 5 }, definition, env))).toEqual([
      ['score', 'CUSTOM:TYPE_MISMATCH'],
    ]);
  });

  it('answers a pathological pattern input within 50 ms', () => {
    const slow = form([field({ key: 'lot', type: 'STRING', constraints: { pattern: '^(a+)+$' } })]);
    const started = performance.now();
    const result = validateForm({ lot: `${'a'.repeat(10_000)}!` }, slow, env);
    expect(performance.now() - started).toBeLessThan(50);
    expect(result.ok).toBe(false);
  });

  it('compares decimals exactly', () => {
    expect(compareDecimal('0.1', '0.10')).toBe(0);
    expect(compareDecimal('-1', '0')).toBe(-1);
    expect(compareDecimal('100.000000000000000001', '100')).toBe(1);
  });
});

describe('attestations and asserts (S11-AC-013)', () => {
  const definition = form(
    [field({ key: 'attest', type: 'ATTESTATION', required: true })],
    [{ key: 'rule', expr: 'always-false', messageKey: 'pos.form.assert.rule' }],
  );

  it('refuses a required attestation that is false', () => {
    const result = validateForm({ attest: false }, form([definition.fields[0] as FormField]), env);
    expect(errorsOf(result)).toEqual([['attest', 'CUSTOM:ATTESTATION_REQUIRED']]);
  });

  it('reports a failed assert once the fields are valid', () => {
    const result = validateForm({ attest: true }, definition, { variables: {}, evaluator });
    expect(errorsOf(result)).toEqual([['', 'CUSTOM:ASSERT_FAILED']]);
  });
});

describe('size limit', () => {
  it('refuses a submission over 64 KB', () => {
    const definition = form([field({ key: 'notes', type: 'TEXT' })]);
    const result = validateForm({ notes: 'x'.repeat(70_000) }, definition, env);
    expect(errorsOf(result)).toEqual([['', 'PAYLOAD_TOO_LARGE']]);
  });
});
