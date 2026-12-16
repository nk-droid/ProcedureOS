import { readFileSync } from 'node:fs';
import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  ACCEPTABLE_VERIFICATION_METHODS,
  APPROVAL_OUTCOMES,
  ContextFactsSchema,
  DecisionRulesSchema,
  EffectivitySchema,
  InlineContextContractSchema,
  NODE_TYPES,
  OBLIGATION_LIFECYCLES,
  ObligationsSchema,
  parsePdl,
  PdlFragmentSchema,
  RestrictionPolicySchema,
  validatePdlSchema,
} from '../../src/index.js';
import { issues, without, yaml } from './support.js';

const EXCERPT = readFileSync(new URL('../fixtures/srs-8-5-excerpt.txt', import.meta.url), 'utf8');

function excerpt(): Record<string, unknown> {
  return yaml(EXCERPT) as Record<string, unknown>;
}

describe('SRS §8.5 excerpt (S06-AC-002)', () => {
  it('validates in FRAGMENT mode with zero diagnostics', () => {
    const parsed = parsePdl(EXCERPT);
    expect(parsed.ok).toBe(true);
    const result = validatePdlSchema(parsed.ok ? parsed.value : null, undefined, {
      mode: 'FRAGMENT',
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('round-trips every field into the typed document', () => {
    const value = excerpt();
    const typed = PdlFragmentSchema.parse(value);
    expect(JSON.parse(JSON.stringify(typed))).toEqual(JSON.parse(JSON.stringify(value)));
  });

  it('uses the S00 §9 enums', () => {
    expect(NODE_TYPES).toEqual(CANONICAL_ENUMS.NodeType);
    expect(APPROVAL_OUTCOMES).toEqual(['APPROVE', 'REJECT', 'REQUEST_CHANGES']);
    expect(OBLIGATION_LIFECYCLES.map((token) => token.toUpperCase())).toEqual(
      CANONICAL_ENUMS.ObligationLifecycle,
    );
    expect(ACCEPTABLE_VERIFICATION_METHODS).toEqual([
      'SUBMITTED_UNVERIFIED',
      'HUMAN_ATTESTED',
      'SOURCE_CONFIRMED',
    ]);
    const facts = excerpt()['contextFacts'] as Record<
      string,
      { fields: { state: { values: string[] } } }
    >;
    expect(facts['qualityContext']?.fields.state.values).toEqual(CANONICAL_ENUMS.FactState);
  });
});

describe('decision rules (§4.1.9, S06-DR-043)', () => {
  const rules = (): Record<string, unknown> => ({ ...(excerpt()['decisionRules'] as object) });

  it('requires otherwise and at least one rule', () => {
    const withoutOtherwise = without(rules(), 'otherwise');
    expect(issues(DecisionRulesSchema, withoutOtherwise)).toEqual([
      'REQUIRED_FIELD_MISSING /otherwise',
    ]);
    expect(issues(DecisionRulesSchema, { ...rules(), rules: [] })).toEqual([
      'VALUE_OUT_OF_RANGE /rules',
    ]);
  });

  it('checks routes, rule IDs and the evaluation order', () => {
    const value = rules();
    const list = value['rules'] as Record<string, unknown>[];
    const bad = {
      ...value,
      evaluation: 'all_matches',
      routeClasses: { STANDARD: 'proceed', review: 'review' },
      rules: [
        { ...list[0], route: 'context_review' },
        list[1],
        { ...list[2], id: list[1]?.['id'] },
      ],
    };
    expect(issues(DecisionRulesSchema, bad)).toEqual([
      'DUPLICATE_IDENTIFIER /rules/2/id',
      'INVALID_ENUM_VALUE /evaluation',
      'INVALID_IDENTIFIER /routeClasses/review',
      'INVALID_IDENTIFIER /rules/0/route',
    ]);
  });

  it('rejects an output named like an expression root or a fact', () => {
    const value = excerpt();
    const decisionRules = value['decisionRules'] as Record<string, Record<string, unknown>>;
    const named = (name: string) => ({
      ...value,
      decisionRules: { ...decisionRules, output: { ...decisionRules['output'], name } },
    });
    expect(issues(PdlFragmentSchema, named('vars'))).toEqual([
      'INVALID_IDENTIFIER /decisionRules/output/name',
    ]);
    expect(issues(PdlFragmentSchema, named('qualityContext'))).toEqual([
      'DUPLICATE_IDENTIFIER /decisionRules/output/name',
    ]);
  });
});

describe('context contract and facts (§4.1.8)', () => {
  const contract = (): Record<string, unknown> => ({ ...(excerpt()['contextContract'] as object) });

  it.each([
    ['maxAgeSeconds', 0, 'VALUE_OUT_OF_RANGE /maxAgeSeconds'],
    ['noResultsMeansClear', true, 'INVALID_ENUM_VALUE /noResultsMeansClear'],
    ['discovery', 'adapter:graph', 'INVALID_VERSIONED_REF /discovery'],
    ['requiredFacts', ['quality.state.extra'], 'INVALID_IDENTIFIER /requiredFacts/0'],
    ['authoritativeRecords', [], 'VALUE_OUT_OF_RANGE /authoritativeRecords'],
  ])('rejects %s = %j', (field, value, expected) => {
    expect(issues(InlineContextContractSchema, { ...contract(), [field]: value })).toEqual([
      expected,
    ]);
  });

  it('accepts a referenced contract and authoritative-record lists', () => {
    const document = excerpt();
    expect(
      issues(PdlFragmentSchema, {
        ...document,
        contextContract: { ref: 'context-contract:quality@1.0.0' },
      }),
    ).toEqual([]);
    const records = ['adapter:a@1.0.0', 'adapter:b@1.0.0'];
    expect(
      issues(InlineContextContractSchema, { ...contract(), authoritativeRecords: records }),
    ).toEqual([]);
  });

  it('rejects facts named like expression roots and facts without a contract', () => {
    const fact = { type: 'schema:q@1.0.0', fields: { state: { type: 'string' } } };
    expect(issues(ContextFactsSchema, { inputs: fact })).toEqual(['INVALID_IDENTIFIER /inputs']);
    expect(issues(ContextFactsSchema, { quality: { ...fact, type: 'evidence:q@1.0.0' } })).toEqual([
      'INVALID_VERSIONED_REF /quality/type',
    ]);
    const rest = without(excerpt(), 'contextContract', 'onMaterialContextChange');
    expect(issues(PdlFragmentSchema, rest)).toEqual(['REQUIRED_FIELD_MISSING /contextContract']);
  });

  it('requires onMaterialContextChange with a context contract', () => {
    const rest = without(excerpt(), 'onMaterialContextChange');
    expect(issues(PdlFragmentSchema, rest)).toEqual([
      'REQUIRED_FIELD_MISSING /onMaterialContextChange',
    ]);
  });
});

describe('obligations, restriction policy, effectivity (§4.1.10–§4.1.15)', () => {
  it('requires when exactly for conditional obligations', () => {
    const base = { node: 'review' };
    expect(issues(ObligationsSchema, { a: { ...base, applicability: 'conditional' } })).toEqual([
      'REQUIRED_FIELD_MISSING /a/when',
    ]);
    expect(
      issues(ObligationsSchema, { a: { ...base, applicability: 'always', when: 'true' } }),
    ).toEqual(['INVALID_FIELD_TYPE /a/when']);
    expect(
      issues(ObligationsSchema, {
        a: { ...base, applicability: 'conditional', when: 'inputs.x', waivable: true },
      }),
    ).toEqual([]);
    expect(issues(ObligationsSchema, { a: { ...base, applicability: 'sometimes' } })).toEqual([
      'INVALID_ENUM_VALUE /a/applicability',
    ]);
  });

  it('bounds the restricted validity interval', () => {
    const policy = { ...(excerpt()['restrictionPolicy'] as object) };
    expect(issues(RestrictionPolicySchema, { ...policy, maximumValidityDays: 0 })).toEqual([
      'VALUE_OUT_OF_RANGE /maximumValidityDays',
    ]);
    expect(
      issues(RestrictionPolicySchema, { ...policy, unresolvedFindingsRemainVisible: false }),
    ).toEqual(['INVALID_ENUM_VALUE /unresolvedFindingsRemainVisible']);
  });

  it('orders effectivity times', () => {
    const from = '2026-12-16T10:00:00Z';
    expect(
      issues(EffectivitySchema, { effectiveFrom: from, effectiveUntil: '2026-12-16T10:00:00.5Z' }),
    ).toEqual([]);
    expect(issues(EffectivitySchema, { effectiveFrom: from, effectiveUntil: from })).toEqual([
      'VALUE_OUT_OF_RANGE /effectiveUntil',
    ]);
    expect(issues(EffectivitySchema, { effectiveFrom: '2026-12-16' })).toEqual([
      'INVALID_FIELD_TYPE /effectiveFrom',
    ]);
  });
});
