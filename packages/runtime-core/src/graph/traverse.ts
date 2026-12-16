import type { RuntimeEdge, RuntimeIr, RuntimeNode } from '../types/ir-view.js';

/*
 * Edge traversal (T10-010, design §5.4): which edge a completed node follows. A rule-evaluated
 * decision records its route (`ENHANCED`) as the step outcome and follows `ROUTE:<route>`; guarded
 * edges (`GUARD`, plain
 * conditions) are tried in priority order and the first `TRUE` wins (exclusive), else the default
 * edge; other nodes follow the edge named by their outcome token, else `NEXT`. Edges are already
 * sorted by priority (adapter).
 */

/** Outcome tokens that put the target on the exception path (design §5.4 approval REJECT). */
export const EXCEPTION_TOKENS: readonly string[] = [
  'REJECT',
  'REQUEST_CHANGES',
  'FAILED',
  'FAILURE',
  'ERROR',
];

export type GuardTruth = 'TRUE' | 'FALSE' | 'UNKNOWN';

export function outgoing(ir: RuntimeIr, nodeId: string): RuntimeEdge[] {
  return ir.edges.filter((edge) => edge.from === nodeId);
}

export const routeToken = (route: string) => `ROUTE:${route}`;

/** The outcome token a completed node reports when its step recorded none. */
export function defaultOutcome(node: RuntimeNode): string {
  return node.outcomes.includes('COMPLETED') ? 'COMPLETED' : 'NEXT';
}

/**
 * The edge `node` follows for `outcome`, or `null` when none applies (the step then blocks with
 * `PREREQUISITE_INCOMPLETE`; the compiler prevents it for well-formed IR).
 */
export function chooseEdge(
  ir: RuntimeIr,
  node: RuntimeNode,
  outcome: string | null,
  guard: (edge: RuntimeEdge) => GuardTruth,
): RuntimeEdge | null {
  const edges = outgoing(ir, node.id);
  const guarded = edges.filter((edge) => edge.on === 'GUARD' || edge.guard !== null);
  if (guarded.length > 0 && node.decisionMode !== 'DECISION_RULES') {
    const taken = guarded.find((edge) => guard(edge) === 'TRUE');
    return taken ?? edges.find((edge) => edge.isDefault) ?? null;
  }
  if (node.decisionMode === 'DECISION_RULES') {
    return outcome === null
      ? null
      : (edges.find((edge) => edge.on === routeToken(outcome)) ?? null);
  }
  const token = outcome ?? defaultOutcome(node);
  return (
    edges.find((edge) => edge.on === token) ??
    edges.find((edge) => edge.on === 'NEXT') ??
    edges.find((edge) => edge.isDefault) ??
    null
  );
}
