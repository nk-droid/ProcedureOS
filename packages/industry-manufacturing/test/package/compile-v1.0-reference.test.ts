import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { compile, type CompileOutput } from '@procedureos/compiler';
import { evaluate, toTypedValue, type Evaluable, type ExprNode } from '@procedureos/pdl';
import {
  CLAUSE_MAP_PATH,
  procedureText,
  PUBLICATION_OPTIONS,
  referenceEnvironment,
} from './support/compile-env.js';

/**
 * T19-007: the reference procedure v1.0.0 compiles against the package and carries clause
 * provenance that agrees with the reviewed clause map of SOP-SQ-001 v1.0 (T19-013).
 */

type Json = Record<string, unknown>;
const text = procedureText();
const doc = parse(text) as Json & {
  steps: (Json & { id: string; type: string })[];
  transitions: (Json & { from: string; on?: string })[];
  decisionRules: { rules: (Json & { id: string; provenance: string[] })[] };
  obligations: Record<string, Json & { provenance: string[] }>;
};
const out = compile({ text }, referenceEnvironment(), PUBLICATION_OPTIONS);
const ir = out.ir;
const compiled = (edit: (t: string) => string): CompileOutput =>
  compile({ text: edit(text) }, referenceEnvironment(), PUBLICATION_OPTIONS);
const errors = (o: CompileOutput) =>
  o.diagnostics.filter((d) => d.severity === 'ERROR').map((d) => d.code);

type MapTarget = { kind: string; elementKey: string; pdlPath?: string };
const clauseMap = parse(readFileSync(CLAUSE_MAP_PATH, 'utf8')) as {
  clauses: { clause: string; anchor: string; targets?: MapTarget[] }[];
};

/** Design §5.2 nodes kept in R1, plus the two the acyclic graph adds. */
const NODES = {
  start: 'start',
  resolveScope: 'validation',
  scopeIdentityReview: 'human_task',
  evaluateQualityContext: 'decision',
  contextReview: 'human_task',
  qualityHoldReview: 'human_task',
  reevaluateQualityContext: 'decision',
  collectSupplierIdentity: 'evidence_collection',
  collectContainment: 'evidence_collection',
  qualityReview: 'approval',
  complianceReview: 'approval',
  approveRestrictedDisposition: 'approval',
  financeApproval: 'approval',
  recordQualificationDecision: 'service_action',
  routeRecordedDisposition: 'decision',
  decisionRevalidationReview: 'human_task',
  endQualified: 'end',
  endQualifiedWithRestrictions: 'end',
  endRejected: 'end',
  endContextUnresolved: 'end',
  endOnHold: 'end',
  endScopeUnresolved: 'end',
  endCorrectionLimitReached: 'end',
};

/** The IR provenance target a clause-map target points at. */
function irTarget(t: MapTarget): string | null {
  if (t.kind === 'EVIDENCE_CONTRACT') return null;
  if (t.kind === 'NODE') return `node:${t.elementKey}`;
  if (t.kind === 'OBLIGATION' || t.pdlPath?.startsWith('/obligations/') === true) {
    return `obligation:${t.elementKey}`;
  }
  if (t.pdlPath?.startsWith('/decisionRules/rules/') === true) return `rule:${t.elementKey}`;
  if (t.pdlPath === '/decisionRules/otherwise') return 'policy:decisionRules';
  return `field:${t.pdlPath ?? ''}`;
}

/** First-match evaluation of the compiled rules (S06-DR-043): UNKNOWN takes `onUnknown`. */
function route(facts: Json): string {
  const rules = ir?.decisionRules;
  const type = out.state.scope?.roots.get('qualityContext')?.type;
  if (rules === undefined || rules === null || type === undefined) throw new Error('no rules');
  const value = toTypedValue(type, facts);
  if ('error' in value) throw new Error('facts do not match the schema');
  const bindings = new Map([['qualityContext', value]]);
  for (const rule of [...rules.rules].sort((a, b) => a.order - b.order)) {
    const expr: Evaluable = { ast: rule.when.ast as unknown as ExprNode };
    const result = evaluate(expr, bindings, { evaluationTime: '2026-12-18T10:00:00Z' });
    if (!result.ok) throw new Error(result.error.code);
    const tri = result.tri ?? 'UNKNOWN';
    const outcome = tri === 'FALSE' ? 'NEXT' : rule.outcomes[tri];
    if (outcome !== 'NEXT') return `${rule.id}→${outcome.route}`;
  }
  return `otherwise→${rules.otherwise.route}`;
}
const facts = (over: Json): Json => ({
  state: 'known',
  scopeResolved: true,
  applicableUnresolvedFinding: false,
  requiredEffectivenessUnverified: false,
  nonWaivableBlocker: false,
  sourceFindingIds: [],
  snapshotId: 'css_01JFD8ZQ4V6M0Z7K3T9W2C5B1A',
  scopeVersion: 'qsc_01JFD8ZQ4V6M0Z7K3T9W2C5B1A',
  ...over,
});

describe('reference procedure v1.0.0 (T19-007)', () => {
  it('compiles for publication with zero ERROR diagnostics', () => {
    expect(errors(out)).toEqual([]);
    expect(out.status).toBe('SUCCEEDED');
    expect(ir).not.toBeNull();
  });

  it('has every node with its type and declared outcomes, all handled', () => {
    expect(Object.fromEntries(doc.steps.map((s) => [s.id, s.type]))).toEqual(NODES);
    const handled = (id: string) =>
      doc.transitions
        .filter((t) => t.from === id && t.on !== undefined)
        .map((t) => t.on)
        .sort();
    for (const approval of doc.steps.filter((s) => s.type === 'approval')) {
      expect([approval.id, handled(approval.id)]).toEqual([
        approval.id,
        ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
      ]);
    }
    for (const id of ['evaluateQualityContext', 'reevaluateQualityContext']) {
      expect([id, handled(id)]).toEqual([
        id,
        ['ROUTE:CONTEXT_REVIEW', 'ROUTE:ENHANCED', 'ROUTE:HOLD', 'ROUTE:STANDARD'],
      ]);
    }
    for (const node of ir?.nodes ?? []) {
      if (node.type === 'end' || node.type === 'decision') continue;
      expect([node.id, node.outcomes.length > 0]).toEqual([node.id, true]);
    }
  });

  it('keeps the rules in first-match order with the design routes and dispositions', () => {
    expect(
      ir?.decisionRules?.rules.map(
        (r) => `${r.id}:${r.outcomes.TRUE.route}:${r.outcomes.TRUE.permittedDispositions.join()}`,
      ),
    ).toEqual([
      'unresolvedContext:CONTEXT_REVIEW:',
      'nonWaivableQualityBlock:HOLD:',
      'applicableQualityRisk:ENHANCED:QUALIFIED_WITH_RESTRICTIONS',
      'verifiedOrdinaryContext:STANDARD:QUALIFIED',
    ]);
    expect(ir?.decisionRules?.otherwise.route).toBe('CONTEXT_REVIEW');
    expect(ir?.decisionRules?.rules[2]?.outcomes.TRUE.activate).toEqual(
      [
        'containment',
        'complianceReview',
        'effectivenessFollowUp',
        'independentQuality',
        'restrictedDisposition',
      ].sort(),
    );
  });

  it('routes NCR-204 to ENHANCED, clean context to STANDARD and unknown to CONTEXT_REVIEW', () => {
    // QR-101 with NCR-204 open and CAPA-88 effectiveness pending (S19 design §3.6).
    const ncr204 = facts({
      applicableUnresolvedFinding: true,
      requiredEffectivenessUnverified: true,
      sourceFindingIds: ['NCR-204'],
    });
    expect(route(ncr204)).toBe('applicableQualityRisk→ENHANCED');
    expect(route(facts({}))).toBe('verifiedOrdinaryContext→STANDARD');
    expect(route(facts({ nonWaivableBlocker: true }))).toBe('nonWaivableQualityBlock→HOLD');
    // S05 reports an unresolved scope (QR-105) as state unknown with null facts.
    const unknown = facts({
      state: 'unknown',
      scopeResolved: null,
      applicableUnresolvedFinding: null,
      requiredEffectivenessUnverified: null,
      nonWaivableBlocker: null,
      sourceFindingIds: null,
      scopeVersion: null,
    });
    expect(route(unknown)).toBe('unresolvedContext→CONTEXT_REVIEW');
    // A null fact never falls through to STANDARD: UNKNOWN takes onUnknown.
    expect(route(facts({ scopeResolved: null }))).toBe('unresolvedContext→CONTEXT_REVIEW');
    expect(route(facts({ nonWaivableBlocker: null }))).toBe(
      'nonWaivableQualityBlock→CONTEXT_REVIEW',
    );
    expect(route(facts({ requiredEffectivenessUnverified: null }))).toBe(
      'applicableQualityRisk→CONTEXT_REVIEW',
    );
    for (const rule of ir?.decisionRules?.rules ?? []) {
      expect([rule.id, rule.outcomes.UNKNOWN]).toEqual([
        rule.id,
        expect.objectContaining({ route: 'CONTEXT_REVIEW', permittedDispositions: [] }),
      ]);
    }
  });

  it('gives every rule and obligation a clause of clause-map v1.0', () => {
    const anchors = new Set(clauseMap.clauses.map((c) => c.anchor));
    const cited = [
      ...doc.decisionRules.rules.map((r) => [r.id, r.provenance] as const),
      ...Object.entries(doc.obligations).map(([id, o]) => [id, o.provenance] as const),
    ];
    for (const [id, refs] of cited) {
      expect([id, refs.length > 0]).toEqual([id, true]);
      for (const ref of refs) {
        expect([id, anchors.has(ref.replace('source-clause:', ''))]).toEqual([id, true]);
      }
    }
  });

  it('IR provenance equals the clause map targets, element by element', () => {
    const expected = new Map<string, string[]>();
    for (const entry of clauseMap.clauses) {
      for (const t of entry.targets ?? []) {
        const target = irTarget(t);
        if (target === null) continue;
        const list = expected.get(target) ?? [];
        if (!list.includes(entry.anchor)) list.push(entry.anchor);
        expected.set(target, list);
      }
    }
    const actual = new Map(
      (ir?.provenance ?? []).map((e) => [e.id, e.clauses.map((c) => c.anchor).sort()]),
    );
    expect(Object.fromEntries(actual)).toEqual(
      Object.fromEntries([...expected].map(([k, v]) => [k, v.sort()])),
    );
    for (const rule of doc.decisionRules.rules) {
      const path = clauseMap.clauses
        .flatMap((c) => c.targets ?? [])
        .find((t) => t.kind === 'RULE' && t.elementKey === rule.id)?.pdlPath;
      expect(path).toBe(`/decisionRules/rules/${String(doc.decisionRules.rules.indexOf(rule))}`);
    }
  });

  it('rejects an unknown clause anchor and a nullable-boolean type error', () => {
    expect(
      errors(compiled((t) => t.replace("'source-clause:id:SQ-4.4'", "'source-clause:id:SQ-9.9'"))),
    ).toEqual(['PROVENANCE_ANCHOR_UNKNOWN']);
    const typo = compiled((t) =>
      t.replace(
        "'qualityContext.nonWaivableBlocker == true'",
        "'qualityContext.nonWaivableBlocker == 1'",
      ),
    );
    expect(typo.status).toBe('FAILED');
    expect(errors(typo)).toEqual(['TYPE_MISMATCH']);
  });
});
