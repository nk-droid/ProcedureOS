import type { Instant, RuntimeTypedValue } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildInputs } from '../../src/decision/inputs.js';
import { materialInputNames } from '../../src/decision/material-hash.js';
import { evaluateDecision } from '../../src/decision/record.js';
import type { RuntimeEvaluator } from '../../src/types/env.js';
import {
  AT,
  evaluator,
  field,
  referenceIr,
  snapshot,
  supplierQualificationIr,
} from '../support/reference.js';
import type { DecisionSnapshot } from '../../src/decision/inputs.js';
import type { QualityFacts } from '../support/reference.js';

const ir = referenceIr();
const RUN_INPUTS: Readonly<Record<string, RuntimeTypedValue>> = {
  supplierId: { t: 'string', v: 'SUP-7' },
  declaredCriticality: { t: 'enum', v: 'high' },
};

const decide = (facts: QualityFacts | null, options: { coverage?: 'PARTIAL'; at?: Instant } = {}) =>
  evaluateDecision(
    ir,
    {
      snapshot: facts === null ? null : snapshot(facts, options.coverage),
      runInputs: RUN_INPUTS,
      evaluationTime: options.at ?? AT,
    },
    evaluator,
  );

const inputNamed = (facts: QualityFacts | null, name: string, coverage?: 'PARTIAL') =>
  buildInputs(ir, facts === null ? null : snapshot(facts, coverage), RUN_INPUTS).find(
    (i) => i.name === name,
  );

describe('typed decision inputs (T10-006)', () => {
  it('routes verified ordinary context STANDARD and an applicable finding ENHANCED', () => {
    expect(decide({})).toMatchObject({
      route: 'STANDARD',
      matchedRuleIds: ['verifiedOrdinaryContext'],
      permittedDispositions: ['QUALIFIED'],
      activatedObligations: [],
    });
    const enhanced = decide({ applicableUnresolvedFinding: field(true) });
    expect(enhanced).toMatchObject({
      route: 'ENHANCED',
      matchedRuleIds: ['applicableQualityRisk'],
    });
    expect(enhanced?.activatedObligations).toHaveLength(1);
    expect(enhanced?.activatedObligations[0]).toMatchObject({
      key: 'containment',
      ruleId: 'applicableQualityRisk',
      lifecycle: 'EXECUTION_GATE',
      supportingFacts: {
        inputNames: ['qualityContext.applicableUnresolvedFinding'],
        factIds: ['NCR-204'],
        snapshotId: 'css_01JF0000000000000000000001',
      },
    });
    expect(enhanced?.ruleResults.map((r) => r.result)).toEqual([
      'FALSE',
      'FALSE',
      'TRUE',
      'NOT_EVALUATED',
    ]);
  });

  it('turns an AI-suggested false into unknown and a non-STANDARD route (S10-AC-016)', () => {
    const facts = {
      applicableUnresolvedFinding: field(false, { provenanceClass: 'AI_SUGGESTION' }),
    };
    expect(inputNamed(facts, 'qualityContext.applicableUnresolvedFinding')).toMatchObject({
      state: 'unknown',
      value: null,
      exclusionReason: 'AI_SUGGESTION_NOT_AUTHORITATIVE',
    });
    const decision = decide(facts);
    expect(decision?.route).not.toBe('STANDARD');
    expect(decision?.route).toBe('CONTEXT_REVIEW');
    expect(decision?.reasonCodes).toContain('RULE_INPUT_UNKNOWN');
  });

  it('never evaluates an unknown required fact as false (S10-AC-014)', () => {
    const cases: QualityFacts[] = [
      { nonWaivableBlocker: field(false, { verificationStatus: 'DISCOVERED_UNVERIFIED' }) },
      { applicableUnresolvedFinding: field(null) },
      { applicableUnresolvedFinding: field(null, { valueState: 'NULL_CONFLICT' }) },
    ];
    for (const facts of cases) expect(decide(facts)?.route).toBe('CONTEXT_REVIEW');
    // A negative fact without complete coverage is not evidence of absence.
    expect(inputNamed({}, 'qualityContext.nonWaivableBlocker', 'PARTIAL')).toMatchObject({
      state: 'unknown',
      exclusionReason: 'COVERAGE_INSUFFICIENT',
    });
    expect(decide({}, { coverage: 'PARTIAL' })?.route).toBe('CONTEXT_REVIEW');
  });

  it('makes every fact unknown (COVERAGE_INSUFFICIENT) without a snapshot', () => {
    const inputs = buildInputs(ir, null, RUN_INPUTS);
    const facts = inputs.filter((i) => i.name.startsWith('qualityContext.'));
    expect(facts).toHaveLength(4);
    for (const input of facts) {
      expect(input).toMatchObject({ state: 'unknown', exclusionReason: 'COVERAGE_INSUFFICIENT' });
    }
    expect(inputs.find((i) => i.name === 'inputs.declaredCriticality')).toMatchObject({
      state: 'known',
      value: 'high',
      provenanceClass: 'USER_PROVIDED',
    });
    expect(decide(null)?.route).toBe('CONTEXT_REVIEW');
  });

  it('treats an evaluator failure or limit as UNKNOWN', () => {
    const failing: RuntimeEvaluator = {
      evaluate: () => ({ ok: false, error: { code: 'STEP_LIMIT', at: 'x' }, steps: 10_001 }),
    };
    const decision = evaluateDecision(
      ir,
      { snapshot: snapshot(), runInputs: RUN_INPUTS, evaluationTime: AT },
      failing,
    );
    expect(decision).toMatchObject({ route: 'CONTEXT_REVIEW', matchedRuleIds: [] });
    expect(decision?.reasonCodes).toEqual(
      expect.arrayContaining(['RULE_EVALUATION_FAILED', 'NO_RULE_MATCHED']),
    );
  });

  it('hashes deterministically: same inputs and time, same evaluation hash (S10-AC-017)', () => {
    const flags = fc.constantFrom(true, false, null);
    fc.assert(
      fc.property(flags, flags, flags, (finding, blocker, scope) => {
        const facts: QualityFacts = {
          applicableUnresolvedFinding: field(finding),
          nonWaivableBlocker: field(blocker),
          scopeResolved: field(scope),
        };
        const a = decide(facts);
        const b = decide(facts);
        expect(b?.evaluationHash).toBe(a?.evaluationHash);
        expect(b?.materialInputsHash).toBe(a?.materialInputsHash);
        const later = decide(facts, { at: '2026-12-10T12:00:01.000Z' as Instant });
        expect(later?.evaluationHash).not.toBe(a?.evaluationHash);
        expect(later?.materialInputsHash).toBe(a?.materialInputsHash);
      }),
    );
    expect(decide({ applicableUnresolvedFinding: field(true) })?.materialInputsHash).not.toBe(
      decide({})?.materialInputsHash,
    );
  });
});

describe('material inputs (S10-DR-025)', () => {
  const supplier = supplierQualificationIr();
  /** A re-read of `qualityContext`: a new snapshot whose own ID and finding list ride along. */
  const reread = (id: string, facts: Parameters<typeof snapshot>[0] = {}, findings = ['A']) => {
    const base = snapshot(facts);
    const context = base.facts['qualityContext'];
    if (context === undefined) throw new Error('no qualityContext');
    return {
      ...base,
      id,
      facts: {
        qualityContext: {
          ...context,
          fields: {
            ...context.fields,
            snapshotId: field(id),
            scopeVersion: field(null),
            sourceFindingIds: field(findings),
          },
        },
      },
    } as DecisionSnapshot;
  };
  const evaluateOn = (snap: DecisionSnapshot) =>
    evaluateDecision(
      supplier,
      { snapshot: snap, runInputs: RUN_INPUTS, evaluationTime: AT },
      evaluator,
    );

  it('hashes only the inputs a rule reads, while recording every input', () => {
    const names = [...materialInputNames(supplier.rules ?? { rules: [] })].sort();
    expect(names).toEqual([
      'qualityContext.applicableUnresolvedFinding',
      'qualityContext.nonWaivableBlocker',
      'qualityContext.requiredEffectivenessUnverified',
      'qualityContext.scopeResolved',
      'qualityContext.state',
    ]);
    const decision = evaluateOn(reread('css_01JF0000000000000000000A01'));
    expect(decision?.inputs.map((i) => i.name)).toEqual(
      expect.arrayContaining(['qualityContext.snapshotId', 'qualityContext.sourceFindingIds']),
    );
  });

  it('gives a re-read of unchanged facts under a new snapshot ID the same hashes', () => {
    const first = evaluateOn(reread('css_01JF0000000000000000000A01'));
    const again = evaluateOn(reread('css_01JF0000000000000000000A02', {}, ['A', 'B']));
    expect(again?.snapshotId).not.toBe(first?.snapshotId);
    expect(again?.materialInputsHash).toBe(first?.materialInputsHash);
    // A replay of the same evaluation reproduces its evaluation hash (S10-AC-017).
    expect(again?.evaluationHash).toBe(first?.evaluationHash);
  });

  it('changes the material hash when a fact a rule reads changes', () => {
    const first = evaluateOn(reread('css_01JF0000000000000000000A01'));
    const changed = evaluateOn(
      reread('css_01JF0000000000000000000A02', { applicableUnresolvedFinding: field(true) }),
    );
    expect(changed?.route).toBe('ENHANCED');
    expect(changed?.materialInputsHash).not.toBe(first?.materialInputsHash);
    const unknown = evaluateOn(
      reread('css_01JF0000000000000000000A03', { nonWaivableBlocker: field(null) }),
    );
    expect(unknown?.materialInputsHash).not.toBe(first?.materialInputsHash);
  });
});
