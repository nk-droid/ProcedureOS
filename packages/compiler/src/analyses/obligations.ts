import {
  exprHash,
  type Diagnostic,
  type DiagnosticLocation,
  type ObligationDecl,
  type RangeResolver,
} from '@procedureos/pdl';
import type { Cfg, CfgEdge } from '../cfg/graph.js';
import { compilerDiagnostic } from '../diagnostics.js';
import type { NormalizedNode, NormalizedProcedure } from '../normalize/normalize.js';
import type { CompiledExpressions } from '../pipeline/expressions.js';
import { EVIDENCE_CAPABLE } from './evidence.js';

/**
 * Obligation and conditional-evidence analyses (design §5.3.6, CDR-019, T06-025): activation
 * points per applicability, satisfiability, success paths that skip an execution-gate obligation
 * (shortest witness, ties by edge ID), lifecycle completeness, never-activated obligations,
 * non-waivable waivers and evidence that ignores its obligation's condition.
 */

export type ObligationInput = {
  readonly model: NormalizedProcedure;
  readonly cfg: Cfg;
  readonly expressions: CompiledExpressions;
  readonly sourceMap?: RangeResolver;
};

/** Where an obligation becomes active: a node, entered through an edge unless it is the entry. */
export type ActivationPoint = { readonly node: string; readonly edge: CfgEdge | null };

export function obligationLifecycle(
  model: NormalizedProcedure,
  obligation: ObligationDecl,
): 'execution_gate' | 'qualification_condition' {
  return (
    obligation.lifecycle ??
    model.document.policies?.activatedObligations?.defaultLifecycle ??
    'execution_gate'
  );
}

/** Routes whose outcome activates each obligation (rules, unknown outcomes and otherwise). */
function activatingRoutes(model: NormalizedProcedure): Map<string, Set<string>> {
  const routes = new Map<string, Set<string>>();
  const block = model.decisionRules;
  if (block === null) return routes;
  const outcomes = [
    ...block.rules.flatMap((rule) => (rule.onUnknown === null ? [rule] : [rule, rule.onUnknown])),
    ...(block.otherwise === null ? [] : [block.otherwise]),
  ];
  for (const outcome of outcomes) {
    for (const id of outcome.activate) {
      routes.set(id, (routes.get(id) ?? new Set()).add(outcome.route));
    }
  }
  return routes;
}

export function activationPoints(
  input: ObligationInput,
  id: string,
  obligation: ObligationDecl,
  routes: ReadonlyMap<string, ReadonlySet<string>>,
): ActivationPoint[] {
  const { model, cfg, expressions } = input;
  if (
    obligation.applicability === 'always' ||
    obligation.applicability === 'always_before_qualification'
  ) {
    return cfg.entry === null ? [] : [{ node: cfg.entry, edge: null }];
  }
  if (obligation.applicability === 'activated_by_rule') {
    const active = routes.get(id) ?? new Set<string>();
    const ruleNodes = new Set(
      model.nodes.filter((node) => node.evaluate === 'decisionRules').map((node) => node.id),
    );
    return cfg.edges
      .filter((edge) => ruleNodes.has(edge.from) && active.has(edge.token?.slice(6) ?? ''))
      .filter((edge) => edge.token?.startsWith('ROUTE:') === true)
      .map((edge) => ({ node: edge.to, edge }));
  }
  const when = expressions.byPointer.get(`/obligations/${id}/when`) ?? null;
  if (when === null) return [];
  const hash = exprHash(when.ast);
  return cfg.edges
    .filter((edge) => {
      const guard = expressions.edgeGuards.get(edge.id) ?? null;
      return guard !== null && exprHash(guard.ast) === hash;
    })
    .map((edge) => ({ node: edge.to, edge }));
}

/**
 * Shortest path (BFS, edges in ID order) from `from` to a success end that avoids satisfying
 * `satisfier`: the node is removed, except that an approval only satisfies through APPROVE.
 */
function skippingPath(cfg: Cfg, from: string, satisfier: NormalizedNode): CfgEdge[] | null {
  const approval = satisfier.type === 'approval';
  const passable = (edge: CfgEdge) =>
    edge.from !== satisfier.id || (approval && edge.token !== 'APPROVE');
  if (from === satisfier.id && !approval) return null;
  const parent = new Map<string, CfgEdge | null>([[from, null]]);
  const queue = [from];
  for (const current of queue) {
    const node = cfg.nodes.get(current);
    if (node?.type === 'end' && node.endOutcome === 'success') {
      const path: CfgEdge[] = [];
      for (
        let edge = parent.get(current) ?? null;
        edge !== null;
        edge = parent.get(edge.from) ?? null
      ) {
        path.unshift(edge);
      }
      return path;
    }
    for (const edge of cfg.outgoing(current)) {
      if (!passable(edge) || parent.has(edge.to)) continue;
      if (edge.to === satisfier.id && !approval) continue;
      parent.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  return null;
}

function reachableFrom(cfg: Cfg, from: string, blocked: ReadonlySet<string> = new Set()) {
  const seen = new Set([from]);
  const queue = [from];
  for (const current of queue) {
    for (const edge of cfg.outgoing(current)) {
      if (blocked.has(edge.id) || seen.has(edge.to)) continue;
      seen.add(edge.to);
      queue.push(edge.to);
    }
  }
  return seen;
}

export function analyzeObligations(input: ObligationInput): Diagnostic[] {
  const { model, cfg, sourceMap } = input;
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const document = model.document;
  const obligations = document.obligations ?? {};
  const routes = activatingRoutes(model);

  const undeclared = (id: string, pointer: string) => {
    if (Object.hasOwn(obligations, id)) return;
    diagnostics.push(
      compilerDiagnostic('OBLIGATION_UNDECLARED', { ...at(pointer), params: { obligation: id } }),
    );
  };
  for (const rule of model.decisionRules?.rules ?? []) {
    for (const id of rule.activate) undeclared(id, `${rule.pointer}/activate`);
    for (const id of rule.onUnknown?.activate ?? []) {
      undeclared(id, `${rule.pointer}/onUnknown/activate`);
    }
  }
  for (const id of model.decisionRules?.otherwise?.activate ?? []) {
    undeclared(id, '/decisionRules/otherwise/activate');
  }
  for (const node of model.nodes) {
    (node.source.evidence ?? []).forEach((requirement, index) => {
      if (typeof requirement.requiredWhen === 'object') {
        const pointer = `${node.pointer}/evidence/${String(index)}/requiredWhen/obligation`;
        undeclared(requirement.requiredWhen.obligation, pointer);
      }
    });
  }

  const pathCheck = cfg.structureValid && cfg.entry !== null;
  const activationEdges = new Map<string, Set<string>>();
  for (const id of Object.keys(obligations).sort()) {
    const obligation = obligations[id];
    if (obligation === undefined) continue;
    const pointer = `/obligations/${id}`;
    const ids = { obligationId: id };
    const lifecycle = obligationLifecycle(model, obligation);
    const unsatisfiable = (reason: string, extra: object = {}) =>
      diagnostics.push(
        compilerDiagnostic('OBLIGATION_UNSATISFIABLE', {
          ...at(`${pointer}/node`),
          params: { obligation: id, node: obligation.node, reason },
          ...ids,
          ...extra,
        }),
      );

    if (lifecycle === 'qualification_condition') {
      const missing = (['owner', 'dueWithin', 'breachPolicy'] as const).filter(
        (field) => obligation[field] === undefined,
      );
      if (missing.length > 0) {
        diagnostics.push(
          compilerDiagnostic('OBLIGATION_LIFECYCLE_INVALID', {
            ...at(pointer),
            params: { obligation: id, missing: missing.join(', ') },
            ...ids,
          }),
        );
      }
    }
    if (obligation.waivable !== true) {
      for (const [exceptionId, exception] of Object.entries(document.exceptions ?? {})) {
        const index = exception.waiver?.permits.indexOf(id) ?? -1;
        if (index < 0) continue;
        diagnostics.push(
          compilerDiagnostic('UNSAFE_WAIVER_NON_WAIVABLE', {
            ...at(`/exceptions/${exceptionId}/waiver/permits/${String(index)}`),
            params: { obligation: id, exception: exceptionId },
            ...ids,
          }),
        );
      }
    }

    const points = activationPoints(input, id, obligation, routes);
    activationEdges.set(id, new Set(points.flatMap((p) => (p.edge === null ? [] : [p.edge.id]))));
    if (obligation.applicability === 'activated_by_rule' && !routes.has(id)) {
      diagnostics.push(
        compilerDiagnostic('OBLIGATION_NEVER_ACTIVATED', {
          ...at(pointer),
          params: { obligation: id },
          ...ids,
        }),
      );
    }

    const node = cfg.nodes.get(obligation.node);
    if (node === undefined) {
      if (!model.excludedNodeIds.has(obligation.node)) unsatisfiable('the node does not exist');
      continue;
    }
    if (!EVIDENCE_CAPABLE.has(node.type)) {
      unsatisfiable(`a ${node.type} node cannot satisfy an obligation`);
      continue;
    }
    const contract = obligation.evidenceContract;
    if (
      contract !== undefined &&
      !(node.source.evidence ?? []).some((e) => e.contract === contract)
    ) {
      unsatisfiable(`the node collects no ${contract} evidence`);
      continue;
    }
    const role = obligation.approvalRole;
    if (
      role !== undefined &&
      (node.source.type !== 'approval' || node.source.approverRole !== role)
    ) {
      unsatisfiable(`the node is not an approval by role "${role}"`);
      continue;
    }
    if (!pathCheck) continue;

    for (const point of points) {
      const via = point.edge === null ? {} : { edgeId: point.edge.id };
      const from = point.edge === null ? 'the start' : `transition "${point.edge.id}"`;
      if (!reachableFrom(cfg, point.node).has(node.id)) {
        unsatisfiable(`it is not reachable after ${from}`, via);
        continue;
      }
      if (lifecycle !== 'execution_gate') continue;
      const path = skippingPath(cfg, point.node, node);
      if (path === null) continue;
      const witness = point.edge === null ? path : [point.edge, ...path];
      const related = witness.map((edge): { location: DiagnosticLocation; message: string } => ({
        location: { pointer: edge.source.pointer, range: null, edgeId: edge.id },
        message: `${edge.from} → ${edge.to}`,
      }));
      diagnostics.push(
        compilerDiagnostic('SUCCESS_PATH_SKIPS_OBLIGATION', {
          ...at(pointer),
          params: {
            obligation: id,
            node: node.id,
            path: [witness[0]?.from ?? point.node, ...witness.map((edge) => edge.to)].join(' → '),
          },
          related,
          ...ids,
          ...via,
        }),
      );
    }
  }

  if (cfg.entry === null || !cfg.structureValid) return diagnostics;
  for (const node of model.nodes) {
    (node.source.evidence ?? []).forEach((requirement, index) => {
      if (typeof requirement.requiredWhen === 'object') return;
      for (const [id, obligation] of Object.entries(obligations).sort(([a], [b]) =>
        a < b ? -1 : 1,
      )) {
        const conditional =
          obligation.applicability === 'activated_by_rule' ||
          obligation.applicability === 'conditional';
        if (!conditional || obligation.evidenceContract !== requirement.contract) continue;
        const blocked = activationEdges.get(id) ?? new Set<string>();
        if (cfg.entry === null || !reachableFrom(cfg, cfg.entry, blocked).has(node.id)) continue;
        const pointer = `${node.pointer}/evidence/${String(index)}`;
        diagnostics.push(
          compilerDiagnostic('CONDITIONAL_EVIDENCE_MISMATCH', {
            ...at(pointer),
            params: { node: node.id, contract: requirement.contract, obligation: id },
            fixEdits: [
              { pointer: `${pointer}/requiredWhen`, op: 'add', value: { obligation: id } },
            ],
            nodeId: node.id,
            obligationId: id,
          }),
        );
      }
    });
  }
  return diagnostics;
}
