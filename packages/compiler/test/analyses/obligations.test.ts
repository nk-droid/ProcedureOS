import { describe, expect, it } from 'vitest';
import { codes, compileDoc, CONTAINMENT, qualification } from '../support.js';

type Item = Record<string, unknown>;
const base = qualification();
const steps = base['steps'] as Item[];
const edges = base['transitions'] as Item[];
const retarget = (changes: Record<string, string>) =>
  edges.map((edge) => {
    const to = changes[edge['id'] as string];
    return to === undefined ? edge : { ...edge, to };
  });

describe('obligation analyses (T06-025)', () => {
  it('accepts the reference containment obligation', () => {
    expect(compileDoc(base).diagnostics).toEqual([]);
  });

  it('reports an obligation whose node only the STANDARD route reaches (S06-AC-026)', () => {
    // ENHANCED (the activating route) goes straight to its end; STANDARD collects containment.
    const output = compileDoc(
      qualification({
        transitions: retarget({ t06: 'enhanced', t07: 'collectContainment', t08: 'standard' }),
      }),
    );
    expect(output.diagnostics.map((d) => [d.code, d.location.edgeId])).toEqual([
      ['OBLIGATION_UNSATISFIABLE', 't06'],
    ]);
  });

  it('reports an ENHANCED success path that skips the obligation, with a witness (S06-AC-026)', () => {
    const scope = { id: 'scope', type: 'decision', name: 'Scope' };
    const output = compileDoc(
      qualification({
        steps: [...steps, scope],
        transitions: [
          ...retarget({ t06: 'scope' }),
          {
            id: 't10',
            from: 'scope',
            to: 'collectContainment',
            when: "inputs.declaredCriticality == 'critical'",
          },
          { id: 't11', from: 'scope', to: 'enhanced', default: true },
        ],
      }),
    );
    const skip = output.diagnostics.find((d) => d.code === 'SUCCESS_PATH_SKIPS_OBLIGATION');
    expect(
      codes(output).filter((c) => c.startsWith('OBLIGATION') || c.startsWith('SUCCESS')),
    ).toEqual(['SUCCESS_PATH_SKIPS_OBLIGATION']);
    expect(skip?.params['path']).toBe('route → scope → enhanced');
    expect(skip?.related.map((r) => r.location.edgeId)).toEqual(['t06', 't11']);
  });

  it('reports unconditional evidence for a rule-activated obligation (S06-AC-027)', () => {
    const shared = (requiredWhen?: Item) =>
      qualification({
        steps: steps
          .filter((step) => step['id'] !== 'enhanced')
          .map((step) =>
            step['id'] === 'collectContainment'
              ? {
                  ...step,
                  evidence: [
                    {
                      contract: CONTAINMENT,
                      ...(requiredWhen === undefined ? {} : { requiredWhen }),
                    },
                  ],
                }
              : step,
          ),
        transitions: retarget({ t07: 'collectContainment', t08: 'standard' }),
      });
    const output = compileDoc(shared());
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['CONDITIONAL_EVIDENCE_MISMATCH', '/steps/6/evidence/0'],
    ]);
    expect(output.diagnostics[0]?.suggestedFix?.edits).toEqual([
      {
        pointer: '/steps/6/evidence/0/requiredWhen',
        op: 'add',
        value: { obligation: 'containment' },
      },
    ]);
    expect(compileDoc(shared({ obligation: 'containment' })).diagnostics).toEqual([]);
  });

  it('checks declarations, lifecycle, activation and waivers', () => {
    const output = compileDoc(
      qualification({
        obligations: {
          containment: {
            applicability: 'activated_by_rule',
            node: 'collectContainment',
            lifecycle: 'qualification_condition',
            owner: 'quality',
          },
          followUp: { applicability: 'activated_by_rule', node: 'collectContainment' },
        },
        exceptions: {
          lateEvidence: {
            classification: 'WAIVER_REQUEST',
            severity: 'minor',
            handler: 'held',
            waiver: { permits: ['followUp'], approverRole: 'quality', maxDuration: 'P30D' },
          },
        },
        steps: steps.map((step) =>
          step['id'] === 'collectContainment'
            ? {
                ...step,
                evidence: [{ contract: CONTAINMENT, requiredWhen: { obligation: 'missing' } }],
              }
            : step,
        ),
      }),
    );
    expect(output.diagnostics.map((d) => d.code).sort()).toEqual([
      'OBLIGATION_LIFECYCLE_INVALID',
      'OBLIGATION_NEVER_ACTIVATED',
      'OBLIGATION_UNDECLARED',
      'UNSAFE_WAIVER_NON_WAIVABLE',
    ]);
  });
});
