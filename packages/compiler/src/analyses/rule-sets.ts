import type { Diagnostic, IRExpr } from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type {
  NormalizedDecisionRules,
  NormalizedOutcome,
  NormalizedProcedure,
  RouteClass,
} from '../normalize/normalize.js';
import type { AnalysisContext } from './decisions.js';
import { describeValuation, evaluator, guardSet, valuations, type GuardSet } from './valuations.js';

/** Type-checked rule expressions by rule ID (`null` when they failed to type-check). */
export type RuleGuards = ReadonlyMap<
  string,
  { readonly when: IRExpr | null; readonly appliesTo: IRExpr | null }
>;

type Selected = {
  readonly outcome: NormalizedOutcome;
  readonly pointer: string;
  readonly ruleId?: string;
};

/**
 * Rule-set analyses (design §5.3.5, S06-DR-043 … S06-DR-045): route classes, unknown-outcome
 * handling with counter-examples, route coverage at the rule node and reachability of the
 * review/hold paths that handle unknown context.
 */
export function analyzeRuleSet(
  model: NormalizedProcedure,
  rules: RuleGuards,
  schemaRouteClasses: Readonly<Record<string, RouteClass>>,
  context: AnalysisContext,
): Diagnostic[] {
  const block = model.decisionRules;
  if (block === null) return [];
  const { cfg, sourceMap } = context;
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const diagnostics: Diagnostic[] = [];
  const classes: Record<string, RouteClass> = { ...schemaRouteClasses, ...block.routeClasses };

  const outcomes: Selected[] = [
    ...block.rules.flatMap((rule) => [
      { outcome: rule, pointer: rule.pointer, ruleId: rule.id },
      ...(rule.onUnknown === null
        ? []
        : [{ outcome: rule.onUnknown, pointer: `${rule.pointer}/onUnknown`, ruleId: rule.id }]),
    ]),
    ...(block.otherwise === null
      ? []
      : [{ outcome: block.otherwise, pointer: `${block.pointer}/otherwise` }]),
  ];
  const undeclared = new Set<string>();
  for (const { outcome, pointer, ruleId } of outcomes) {
    const routeClass = classes[outcome.route];
    const ids = ruleId === undefined ? {} : { ruleId };
    if (routeClass === undefined) {
      if (undeclared.has(outcome.route)) continue;
      undeclared.add(outcome.route);
      diagnostics.push(
        compilerDiagnostic('ROUTE_CLASS_UNDECLARED', {
          ...at(`${pointer}/route`),
          params: { route: outcome.route },
          ...ids,
        }),
      );
    } else if (routeClass !== 'PROCEED' && outcome.permittedDispositions.length > 0) {
      diagnostics.push(
        compilerDiagnostic('ROUTE_CLASS_VIOLATION', {
          ...at(`${pointer}/permittedDispositions`),
          params: { route: outcome.route, routeClass: routeClass.toLowerCase() },
          ...ids,
        }),
      );
    }
  }

  const exprs: IRExpr[] = [];
  for (const rule of block.rules) {
    const guards = rules.get(rule.id);
    if (
      guards === undefined ||
      guards.when === null ||
      (rule.appliesToWhen !== null && guards.appliesTo === null)
    ) {
      diagnostics.push(
        compilerDiagnostic('ANALYSIS_SKIPPED', {
          ...at(rule.pointer),
          params: { analysis: 'rule set', reason: `rule "${rule.id}" did not type-check` },
          ruleId: rule.id,
        }),
      );
      return diagnostics;
    }
    exprs.push(guards.when);
    if (guards.appliesTo !== null) exprs.push(guards.appliesTo);
  }
  const contextRefs = [...new Set(exprs.flatMap((expr) => expr.contextRefs))].sort();
  const roots = [...new Set(contextRefs.map((ref) => ref.split('.')[0] ?? ref))];
  const set = guardSet(
    exprs,
    context.scope,
    roots.map((root) => `${root}.state`),
  );
  const required = new Set(model.requiredFacts ?? contextRefs);
  const isUnknown = unknownTest(set, required);
  const infeasible = model.requiredFacts === null ? () => false : infeasibleTest(set, required);
  const space = valuations(set, context.seed);
  const truthOf = evaluator(set);

  const produced = new Set<string>();
  const unknownRoutes = new Set<string>();
  const reported = new Set<string>();
  for (const valuation of space.list) {
    const truth = truthOf(valuation);
    const selected = select(block, truth);
    // A contract with complete coverage never reports `known` with a required fact missing, so
    // rules are not judged on such valuations; `otherwise`, where UNKNOWN results fall through,
    // must still be safe on them.
    if (infeasible(valuation) && selected?.ruleId !== undefined) continue;
    const unknown = isUnknown(valuation);
    if (selected !== null) produced.add(selected.outcome.route);
    if (selected !== null && unknown) unknownRoutes.add(selected.outcome.route);
    const route = selected?.outcome.route ?? 'no outcome';
    const unsafe =
      selected === null ||
      (unknown &&
        (classes[selected.outcome.route] === 'PROCEED' ||
          selected.outcome.permittedDispositions.length > 0));
    if (!unsafe || reported.has(route)) continue;
    reported.add(route);
    const counterExample = describeValuation(set, valuation);
    const pointer = selected?.pointer ?? block.pointer;
    diagnostics.push(
      compilerDiagnostic('UNKNOWN_OUTCOME_UNHANDLED', {
        ...at(pointer),
        params: { route, counterExample },
        ...(selected?.ruleId === undefined ? {} : { ruleId: selected.ruleId }),
        related: [
          { location: { pointer, range: null }, message: `counter-example: ${counterExample}` },
        ],
      }),
    );
  }
  if (!space.exhaustive) {
    diagnostics.push(
      compilerDiagnostic('DECISION_ANALYSIS_INCONCLUSIVE', {
        ...at(block.pointer),
        params: { node: 'decisionRules', analysis: 'SAMPLED' },
      }),
    );
  }

  for (const id of cfg.nodeIds) {
    const node = cfg.nodes.get(id);
    if (node?.type !== 'decision' || node.evaluate !== 'decisionRules') continue;
    // Coverage reads the source transitions, so a route whose target was excluded by the
    // schema stage still counts as handled.
    const routeEdges = new Map(
      model.edges
        .filter((edge) => edge.from === id && edge.on?.startsWith('ROUTE:') === true)
        .map((edge) => [(edge.on ?? '').slice('ROUTE:'.length), edge]),
    );
    for (const route of [...produced].sort()) {
      if (routeEdges.has(route)) continue;
      diagnostics.push(
        compilerDiagnostic('ROUTE_UNHANDLED', {
          ...at(node.pointer),
          params: { route, node: id },
          nodeId: id,
        }),
      );
    }
    for (const [route, edge] of routeEdges) {
      if (space.exhaustive && !produced.has(route)) {
        diagnostics.push(
          compilerDiagnostic('ROUTE_NEVER_PRODUCED', {
            ...at(edge.pointer),
            params: { edge: edge.id, route },
            edgeId: edge.id,
          }),
        );
      }
    }
    const unknownEdges = [...unknownRoutes].sort().flatMap((route) => {
      const edge = routeEdges.get(route);
      return edge === undefined ? [] : [{ route, edge }];
    });
    if (unknownEdges.length > 0 && !cfg.structureValid) {
      diagnostics.push(
        compilerDiagnostic('ANALYSIS_SKIPPED', {
          ...at(node.pointer),
          params: {
            analysis: 'unknown-path reachability',
            reason: 'the graph has no entry or a dangling edge',
          },
          nodeId: id,
        }),
      );
      continue;
    }
    for (const { route, edge } of unknownEdges) {
      if (cfg.reachesEnd.has(edge.to) || !cfg.nodes.has(edge.to)) continue;
      diagnostics.push(
        compilerDiagnostic('UNREACHABLE_UNKNOWN_PATH', {
          ...at(edge.pointer),
          params: { route, node: id },
          nodeId: id,
          edgeId: edge.id,
        }),
      );
    }
  }
  return diagnostics;
}

/** First rule whose guard is TRUE; UNKNOWN takes `onUnknown` when declared (S06-DR-043). */
function select(
  block: NormalizedDecisionRules,
  truth: (index: number) => 'TRUE' | 'FALSE' | 'UNKNOWN',
): Selected | null {
  let index = 0;
  for (const rule of block.rules) {
    const when = truth(index);
    index += 1;
    let applies: 'TRUE' | 'FALSE' | 'UNKNOWN' = 'TRUE';
    if (rule.appliesToWhen !== null) {
      applies = truth(index);
      index += 1;
    }
    if (applies !== 'TRUE') continue;
    if (when === 'TRUE') return { outcome: rule, pointer: rule.pointer, ruleId: rule.id };
    if (when === 'UNKNOWN' && rule.onUnknown !== null) {
      return { outcome: rule.onUnknown, pointer: `${rule.pointer}/onUnknown`, ruleId: rule.id };
    }
  }
  return block.otherwise === null
    ? null
    : { outcome: block.otherwise, pointer: `${block.pointer}/otherwise` };
}

/** `state = known` with a required field of the same fact root missing. */
function infeasibleTest(set: GuardSet, required: ReadonlySet<string>) {
  const states = new Map<string, number>();
  set.atoms.forEach((atom, index) => {
    if (!atom.opaque && atom.segs.length === 1 && atom.segs[0] === 'state')
      states.set(atom.root, index);
  });
  const fields = set.atoms.flatMap((atom, index) => {
    const state = states.get(atom.root);
    return required.has(atom.key) && state !== undefined ? [{ index, state }] : [];
  });
  return (valuation: readonly { readonly t: string; readonly v?: unknown }[]) =>
    fields.some(
      ({ index, state }) => valuation[state]?.v === 'known' && valuation[index]?.t === 'null',
    );
}

/** A valuation is unknown when a required fact is null or its fact root is not `known`. */
function unknownTest(set: GuardSet, required: ReadonlySet<string>) {
  const requiredRoots = new Set([...required].map((ref) => ref.split('.')[0] ?? ref));
  const checks = set.atoms.flatMap((atom, index) => {
    if (atom.opaque || atom.segs.length !== 1) return [];
    if (atom.segs[0] === 'state' && requiredRoots.has(atom.root)) return [{ index, state: true }];
    return required.has(atom.key) ? [{ index, state: false }] : [];
  });
  return (valuation: readonly { readonly t: string; readonly v?: unknown }[]) =>
    checks.some(({ index, state }) => {
      const value = valuation[index];
      if (value === undefined || value.t === 'null') return true;
      return state && value.v !== 'known';
    });
}
