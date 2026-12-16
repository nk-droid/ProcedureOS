import {
  nodeFailureOutcomes,
  nodeOutcomeTokens,
  pdlDiagnostic,
  type Diagnostic,
  type RangeResolver,
} from '@procedureos/pdl';
import type { Cfg } from '../cfg/graph.js';
import { compilerDiagnostic } from '../diagnostics.js';
import type {
  NormalizedEdge,
  NormalizedNode,
  NormalizedProcedure,
} from '../normalize/normalize.js';

/**
 * Structural analyses (design §5.3.3, CMP-004, T06-020): transition validity per node type,
 * dead ends, reachability, trap regions, terminals and outcome coverage. Entry, dangling-edge and
 * cycle checks run with the CFG.
 */

/** The outcome an edge handles: its `on`, else the only token of a single-outcome node. */
export function edgeToken(edge: NormalizedEdge, node: NormalizedNode): string | null {
  if (edge.on !== null) return edge.on;
  const tokens = nodeOutcomeTokens(node.source);
  return node.type !== 'decision' && tokens.length === 1 ? (tokens[0] ?? null) : null;
}

function transitionProblem(edge: NormalizedEdge, node: NormalizedNode): string | null {
  if (node.type === 'end') return 'an end node has no outgoing transitions.';
  const guarded = edge.when !== null || edge.isDefault;
  if (node.type === 'decision') {
    if (node.evaluate === 'decisionRules') {
      return edge.on?.startsWith('ROUTE:') === true
        ? null
        : `transitions from rule node "${node.id}" take "on: ROUTE:<route>".`;
    }
    if (edge.on !== null) return `transitions from decision "${node.id}" take "when" or "default".`;
    return null;
  }
  if (guarded) return `only decision nodes take "when" or "default", not "${node.id}".`;
  if (edge.on?.startsWith('ROUTE:') === true) {
    return `"ROUTE:" transitions leave rule-based decision nodes only, not "${node.id}".`;
  }
  const tokens = nodeOutcomeTokens(node.source);
  const token = edgeToken(edge, node);
  if (token === null) {
    return `"${node.id}" has outcomes ${tokens.join(', ')}; name one with "on".`;
  }
  if (!tokens.includes(token)) {
    return `"${node.id}" (${node.type}) has no outcome ${token}; it has ${tokens.join(', ')}.`;
  }
  return null;
}

export function analyzeStructure(
  model: NormalizedProcedure,
  cfg: Cfg,
  sourceMap?: RangeResolver,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const byFrom = new Map<string, NormalizedEdge[]>();
  for (const edge of model.edges) {
    const list = byFrom.get(edge.from) ?? [];
    list.push(edge);
    byFrom.set(edge.from, list);
  }

  const invalid = new Set<string>();
  for (const node of model.nodes) {
    const seen = new Set<string>();
    for (const edge of byFrom.get(node.id) ?? []) {
      let reason = transitionProblem(edge, node);
      const token = node.type === 'decision' ? edge.on : edgeToken(edge, node);
      if (reason === null && token !== null) {
        if (seen.has(token)) reason = `"${node.id}" already has a transition for ${token}.`;
        seen.add(token);
      }
      if (reason === null) continue;
      invalid.add(edge.id);
      diagnostics.push(
        pdlDiagnostic('INVALID_TRANSITION', {
          ...at(edge.on === null ? edge.pointer : `${edge.pointer}/on`),
          params: { id: edge.id, reason },
          edgeId: edge.id,
        }),
      );
    }
  }

  const deadEnds = new Set<string>();
  for (const node of model.nodes) {
    if (node.type === 'end' || (byFrom.get(node.id) ?? []).length > 0) continue;
    deadEnds.add(node.id);
    diagnostics.push(
      compilerDiagnostic('DEAD_END_NODE', {
        ...at(node.pointer),
        params: { node: node.id },
        nodeId: node.id,
      }),
    );
  }

  for (const node of model.nodes) {
    const kind = node.type;
    if (kind === 'end' || kind === 'decision' || deadEnds.has(node.id)) continue;
    const handled = new Set(
      (byFrom.get(node.id) ?? [])
        .filter((edge) => !invalid.has(edge.id))
        .map((edge) => edgeToken(edge, node)),
    );
    const raises = 'onFailure' in node.source && node.source.onFailure !== undefined;
    const failure = new Set(nodeFailureOutcomes(node.source));
    for (const token of nodeOutcomeTokens(node.source)) {
      if (handled.has(token) || (raises && failure.has(token))) continue;
      const code = kind === 'approval' ? 'APPROVAL_OUTCOME_UNHANDLED' : 'OUTCOME_UNHANDLED';
      diagnostics.push(
        compilerDiagnostic(code, {
          ...at(node.pointer),
          params: { node: node.id, outcome: token },
          nodeId: node.id,
        }),
      );
    }
  }

  if (!model.nodes.some((node) => node.type === 'end' && node.endOutcome === 'success')) {
    diagnostics.push(compilerDiagnostic('TERMINAL_MISSING', at('/steps')));
  }

  if (cfg.entry === null) return diagnostics;
  // Nodes whose missing exit is already explained: dead ends, edges into excluded steps.
  const blamed = new Set(deadEnds);
  for (const edge of model.edges) {
    if (model.excludedNodeIds.has(edge.to) || !cfg.nodes.has(edge.to)) blamed.add(edge.from);
  }
  const explained = new Set(blamed);
  const queue = [...blamed];
  for (const id of queue) {
    for (const edge of cfg.incoming(id)) {
      if (!explained.has(edge.from)) {
        explained.add(edge.from);
        queue.push(edge.from);
      }
    }
  }
  for (const id of cfg.nodeIds) {
    const node = cfg.nodes.get(id);
    if (node === undefined) continue;
    if (!cfg.reachable.has(id)) {
      diagnostics.push(
        compilerDiagnostic('NODE_UNREACHABLE', {
          ...at(node.pointer),
          params: { node: id },
          nodeId: id,
        }),
      );
    } else if (!cfg.reachesEnd.has(id) && !explained.has(id)) {
      diagnostics.push(
        compilerDiagnostic('NO_PATH_TO_TERMINAL', {
          ...at(node.pointer),
          params: { node: id },
          nodeId: id,
        }),
      );
    }
  }
  return diagnostics;
}
