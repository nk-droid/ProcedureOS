import type { RuntimeIr, RuntimeNode } from '../types/ir-view.js';
import type { ExecObligation } from '../types/state.js';

/*
 * Prerequisite obligations of a step (SEQ-07, S10-DR-050): the gates that must be met before an
 * actor may act on or close it. They are activated elsewhere (containment before the qualification
 * decision); a step's own evidence and approvals are not prerequisites, they are its work.
 */

/** Nodes from which `target` is reachable, `target` excluded. */
export function upstreamNodes(ir: Pick<RuntimeIr, 'edges'>, target: string): ReadonlySet<string> {
  const into = new Map<string, string[]>();
  for (const edge of ir.edges) {
    const from = into.get(edge.to);
    if (from === undefined) into.set(edge.to, [edge.from]);
    else from.push(edge.from);
  }
  const seen = new Set<string>();
  const queue = [...(into.get(target) ?? [])];
  for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
    if (seen.has(node) || node === target) continue;
    seen.add(node);
    queue.push(...(into.get(node) ?? []));
  }
  return seen;
}

const OPEN: readonly string[] = ['ACTIVE', 'REQUIRES_REVIEW'];
const FINAL: readonly (string | null)[] = ['QUALIFICATION_DECISION', 'EXTERNAL_APPLICATION'];

/**
 * Open execution gates `node` waits for, in key order. The final decision (a qualification
 * decision or its external application) needs every applicable gate of the run
 * (`all_applicable_execution_gate_obligations_satisfied`); any other step needs the gates of the
 * nodes upstream of it and the run-level ones.
 */
export function missingPrerequisites(
  ir: Pick<RuntimeIr, 'edges'>,
  obligations: readonly ExecObligation[],
  node: Pick<RuntimeNode, 'id' | 'controlledAction'>,
): ExecObligation[] {
  const open = obligations.filter(
    (o) => o.lifecycle === 'EXECUTION_GATE' && OPEN.includes(o.status) && o.nodeId !== node.id,
  );
  if (open.length === 0) return [];
  const final = FINAL.includes(node.controlledAction);
  const upstream = final ? null : upstreamNodes(ir, node.id);
  return open
    .filter((o) => upstream === null || o.nodeId === null || upstream.has(o.nodeId))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.instanceSeq - b.instanceSeq));
}
