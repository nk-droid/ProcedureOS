import type { Diagnostic, IRExpr, RangeResolver, TypeScope } from '@procedureos/pdl';
import type { Cfg, CfgEdge } from '../cfg/graph.js';
import { compilerDiagnostic } from '../diagnostics.js';
import { describeValuation, evaluator, guardSet, valuations } from './valuations.js';

/** Per-decision record for the analysis summary. */
export type DecisionSummary = {
  readonly nodeId: string;
  readonly valuations: number;
  readonly exhaustive: boolean;
  readonly opaque: boolean;
};

export type AnalysisContext = {
  readonly cfg: Cfg;
  /** Type-checked guards by edge ID (`null` when the guard failed to type-check). */
  readonly guards: ReadonlyMap<string, IRExpr | null>;
  readonly scope: TypeScope;
  readonly seed: string;
  readonly sourceMap?: RangeResolver;
};

const byPriority = (a: CfgEdge, b: CfgEdge) =>
  a.source.priority - b.source.priority || a.source.index - b.source.index;

/**
 * Decision analyses (design §5.3.5, S06-DR-039): overlap for `exclusive`, completeness without a
 * default, shadowed branches for `first_match`; only TRUE matches (Kleene).
 */
export function analyzeDecisions(context: AnalysisContext): {
  diagnostics: Diagnostic[];
  summaries: DecisionSummary[];
} {
  const { cfg, sourceMap } = context;
  const diagnostics: Diagnostic[] = [];
  const summaries: DecisionSummary[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  for (const id of cfg.nodeIds) {
    const node = cfg.nodes.get(id);
    if (node?.type !== 'decision' || node.evaluate !== 'conditions') continue;
    const branches = cfg
      .outgoing(id)
      .filter((edge) => edge.kind === 'guard')
      .sort(byPriority);
    const hasDefault = cfg.outgoing(id).some((edge) => edge.kind === 'default');
    if (branches.length === 0) continue;
    const exprs = branches.map((edge) => context.guards.get(edge.id) ?? null);
    if (exprs.some((expr) => expr === null)) {
      diagnostics.push(
        compilerDiagnostic('ANALYSIS_SKIPPED', {
          ...at(node.pointer),
          params: { analysis: 'decision', reason: `a guard of "${id}" did not type-check` },
          nodeId: id,
        }),
      );
      continue;
    }
    const set = guardSet(exprs as IRExpr[], context.scope);
    const space = valuations(set, context.seed);
    const evaluate = evaluator(set);
    const firstMatch = new Array<boolean>(branches.length).fill(false);
    let overlap = false;
    let incomplete = false;
    for (const valuation of space.list) {
      const truth = evaluate(valuation);
      const matching = branches.map((_, i) => i).filter((i) => truth(i) === 'TRUE');
      const [first, second] = matching;
      const decisive = node.evaluation === 'exclusive' ? matching : matching.slice(0, 1);
      for (const i of decisive) firstMatch[i] = true;
      const counterExample = describeValuation(set, valuation);
      if (node.evaluation === 'exclusive' && second !== undefined && !overlap) {
        overlap = true;
        diagnostics.push(
          compilerDiagnostic('DECISION_OVERLAP', {
            ...at(node.pointer),
            params: {
              node: id,
              branches: matching.map((i) => `"${branches[i]?.id ?? ''}"`).join(' and '),
              counterExample,
            },
            nodeId: id,
            related: [
              {
                location: { pointer: node.pointer, range: null, nodeId: id },
                message: `counter-example: ${counterExample}`,
              },
            ],
          }),
        );
      }
      if (first === undefined && !hasDefault && !incomplete) {
        incomplete = true;
        diagnostics.push(
          compilerDiagnostic('DECISION_INCOMPLETE', {
            ...at(node.pointer),
            params: { node: id, counterExample },
            nodeId: id,
            related: [
              {
                location: { pointer: node.pointer, range: null, nodeId: id },
                message: `counter-example: ${counterExample}`,
              },
            ],
          }),
        );
      }
    }
    const inconclusive = !space.exhaustive || set.opaque;
    if (inconclusive) {
      diagnostics.push(
        compilerDiagnostic('DECISION_ANALYSIS_INCONCLUSIVE', {
          ...at(node.pointer),
          params: { node: id, analysis: space.exhaustive ? 'OPAQUE' : 'SAMPLED' },
          nodeId: id,
        }),
      );
      if (!hasDefault && !incomplete) {
        diagnostics.push(
          compilerDiagnostic('DECISION_INCOMPLETE', {
            ...at(node.pointer),
            params: { node: id, counterExample: 'a case the analysis could not rule out' },
            nodeId: id,
          }),
        );
      }
    }
    if (space.exhaustive) {
      branches.forEach((edge, i) => {
        if (firstMatch[i] === true) return;
        diagnostics.push(
          compilerDiagnostic('DECISION_BRANCH_SHADOWED', {
            ...at(edge.source.pointer),
            params: { node: id, edge: edge.id },
            nodeId: id,
            edgeId: edge.id,
          }),
        );
      });
    }
    summaries.push({
      nodeId: id,
      valuations: space.list.length,
      exhaustive: space.exhaustive,
      opaque: set.opaque,
    });
  }
  return { diagnostics, summaries };
}
