import { isTerminalStepState } from '../machine/step.js';
import type { RuntimeIr } from '../types/ir-view.js';
import type { ExecStep } from '../types/state.js';

/*
 * Dead-path elimination (T10-010, design §5.5.7, S10-DR-013). A `LOCKED` node is dead when no
 * live step can reach it: forward reachability from every step that is neither `LOCKED` nor
 * terminal, over all IR edges. Completed nodes are not sources, so the branches they did not take
 * drop out, while a node reachable from both branches stays alive.
 */

/** Node IDs of `LOCKED` steps no live step reaches; empty before the graph has started. */
export function deadNodes(ir: RuntimeIr, steps: readonly ExecStep[]): Set<string> {
  const live = steps.filter((s) => s.state !== 'LOCKED' && !isTerminalStepState(s.state));
  const started = steps.some((s) => s.state !== 'LOCKED');
  if (!started) return new Set();
  const next = new Map<string, string[]>();
  for (const edge of ir.edges) next.set(edge.from, [...(next.get(edge.from) ?? []), edge.to]);
  const reached = new Set<string>();
  const queue = live.map((s) => s.nodeId);
  while (queue.length > 0) {
    const nodeId = queue.pop();
    if (nodeId === undefined || reached.has(nodeId)) continue;
    reached.add(nodeId);
    queue.push(...(next.get(nodeId) ?? []));
  }
  return new Set(
    steps.filter((s) => s.state === 'LOCKED' && !reached.has(s.nodeId)).map((s) => s.nodeId),
  );
}
