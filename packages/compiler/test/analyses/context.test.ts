import { describe, expect, it } from 'vitest';
import { compileDoc, ENVIRONMENT, hash, procedure } from '../support.js';

type Item = Record<string, unknown>;
const base = procedure();
const contract = base['contextContract'] as Item;
const quality = (base['contextFacts'] as { qualityContext: Item }).qualityContext;
const rules = base['decisionRules'] as Item;
const withFact = (changes: Item) =>
  procedure({ contextFacts: { qualityContext: { ...quality, ...changes } } });
const CONTRACT_REF = 'context-contract:scoped-quality@1.0.0';
const referenced = (content: Item) => ({
  ...ENVIRONMENT,
  contracts: { [CONTRACT_REF]: { hash: hash('contract'), content } },
});
const omit = (item: Item, ...keys: string[]): Item =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key)));
const withoutFreshness = omit(contract, 'maxAgeSeconds', 'version');

describe('context contract analyses (T06-026)', () => {
  it('reports an undeclared fact at the expression range (S06-AC-022)', () => {
    const [first, ...rest] = rules['rules'] as Item[];
    const when = 'qualityContext.openCapaCount > 0';
    const output = compileDoc(
      procedure({ decisionRules: { ...rules, rules: [{ ...first, when }, ...rest] } }),
    );
    const [undeclared] = output.diagnostics;
    // The rule-set analysis skips the rule with the invalid guard (INFO).
    expect(output.diagnostics.map((d) => d.code)).toEqual([
      'UNDECLARED_CONTEXT_FACT',
      'ANALYSIS_SKIPPED',
    ]);
    expect(undeclared?.location.pointer).toBe('/decisionRules/rules/0/when');
    expect(undeclared?.location.exprRange).toEqual({
      start: 0,
      end: 'qualityContext.openCapaCount'.length,
    });
    expect(undeclared?.location.range).not.toBeNull();
  });

  it('reports a fact source the contract does not permit (S06-AC-024)', () => {
    const output = compileDoc(withFact({ sources: ['qualityFindingRegister', 'supplierPortal'] }));
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer, d.params['source']])).toEqual(
      [['CONTEXT_SOURCE_UNSUPPORTED', '/contextFacts/qualityContext/sources/1', 'supplierPortal']],
    );
    const prohibited = compileDoc(
      procedure({
        contextContract: { ...contract, prohibitedSources: ['qualityFindingRegister'] },
        contextFacts: { qualityContext: { ...quality, sources: ['qualityFindingRegister'] } },
      }),
    );
    expect(prohibited.diagnostics.map((d) => d.code)).toEqual(['CONTEXT_SOURCE_UNSUPPORTED']);
  });

  it('requires freshness on the contract or the fact (S06-AC-025)', () => {
    const document = procedure({ contextContract: { ref: CONTRACT_REF } });
    const stale = compileDoc(document, referenced(withoutFreshness));
    expect(stale.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['CONTEXT_FRESHNESS_UNSPECIFIED', '/contextFacts/qualityContext'],
    ]);
    const fresh = procedure({
      contextContract: { ref: CONTRACT_REF },
      contextFacts: { qualityContext: { ...quality, maxAgeSeconds: 300 } },
    });
    expect(compileDoc(fresh, referenced(withoutFreshness)).diagnostics).toEqual([]);
    expect(compileDoc(document, referenced(contract)).diagnostics).toEqual([]);
  });

  it('checks the negative-fact rule, checkpoints, rule provenance and use', () => {
    const clear = compileDoc(
      procedure({ contextContract: { ref: CONTRACT_REF } }),
      referenced({ ...contract, noResultsMeansClear: true }),
    );
    expect(clear.diagnostics.map((d) => d.code)).toEqual(['NEGATIVE_FACT_RULE_MISSING']);

    const unchecked = compileDoc(procedure({ revalidationCheckpoints: [] }));
    expect(unchecked.diagnostics.map((d) => [d.code, d.params['checkpoint']])).toEqual([
      ['REVALIDATION_CHECKPOINT_MISSING', 'run_start'],
    ]);

    const unsourced = omit(rules, 'provenance');
    const [first, ...rest] = unsourced['rules'] as Item[];
    const output = compileDoc(
      procedure({
        decisionRules: {
          ...unsourced,
          rules: [
            {
              ...first,
              rationale: { reference: 'config:scope-policy', text: 'Unresolved scope.' },
            },
            ...rest,
          ],
        },
      }),
    );
    expect(output.diagnostics.map((d) => [d.code, d.location.ruleId])).toEqual([
      ['RULE_PROVENANCE_MISSING', 'nonWaivableQualityBlock'],
      ['RULE_PROVENANCE_MISSING', 'applicableQualityRisk'],
      ['RULE_PROVENANCE_MISSING', 'verifiedOrdinaryContext'],
    ]);
  });
});
