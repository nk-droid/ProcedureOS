import type { Diagnostic, RangeResolver } from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type {
  NormalizedEdge,
  NormalizedNode,
  NormalizedProcedure,
} from '../normalize/normalize.js';

/**
 * Control-flow graph (design §5.3.3, T06-019). R1 has no loop policies, so every cycle is an
 * error; the graph still provides dominators, postdominators, a stable topological order and
 * cached reachability for later analyses.
 */

export type CfgEdgeKind = 'route' | 'outcome' | 'guard' | 'default' | 'plain';

export type CfgEdge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: CfgEdgeKind;
  /** Outcome token or `ROUTE:<R>` for outcome and route edges. */
  readonly token: string | null;
  readonly source: NormalizedEdge;
};

/** The virtual exit joined from every end node, for postdominators. */
export const EXIT = '';

export type Cfg = {
  readonly nodes: ReadonlyMap<string, NormalizedNode>;
  /** Node IDs in code-point order. */
  readonly nodeIds: readonly string[];
  /** Edges whose ends both exist, in ID order. */
  readonly edges: readonly CfgEdge[];
  readonly outgoing: (id: string) => readonly CfgEdge[];
  readonly incoming: (id: string) => readonly CfgEdge[];
  readonly entry: string | null;
  /** False when the entry is missing or an edge dangles: path analyses are skipped. */
  readonly structureValid: boolean;
  /** Edges reported as closing a cycle. */
  readonly cycleEdges: ReadonlySet<string>;
  /** Immediate dominators from the entry (the entry maps to itself). */
  readonly idom: ReadonlyMap<string, string>;
  /** Immediate postdominators towards {@link EXIT}. */
  readonly ipdom: ReadonlyMap<string, string>;
  /** Kahn order on the graph without cycle edges, ties broken by ID. */
  readonly order: readonly string[];
  readonly reachable: ReadonlySet<string>;
  readonly reachesEnd: ReadonlySet<string>;
  readonly reachesSuccess: ReadonlySet<string>;
  readonly dominates: (a: string, b: string) => boolean;
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function edgeKind(edge: NormalizedEdge): CfgEdgeKind {
  if (edge.on?.startsWith('ROUTE:') === true) return 'route';
  if (edge.on !== null) return 'outcome';
  if (edge.when !== null) return 'guard';
  return edge.isDefault ? 'default' : 'plain';
}

function bfs(starts: Iterable<string>, next: (id: string) => Iterable<string>): Set<string> {
  const seen = new Set<string>(starts);
  const queue = [...seen];
  for (const current of queue) {
    for (const id of next(current)) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return seen;
}

/** Cooper–Harvey–Kennedy iterative dominators over the nodes reachable from `root`. */
export function dominatorTree(
  root: string,
  successors: (id: string) => readonly string[],
  predecessors: (id: string) => readonly string[],
): Map<string, string> {
  const postorder: string[] = [];
  const visited = new Set<string>([root]);
  const stack: { id: string; next: number }[] = [{ id: root, next: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame === undefined) break;
    const succ = successors(frame.id);
    const child = succ[frame.next];
    frame.next += 1;
    if (child === undefined) {
      postorder.push(frame.id);
      stack.pop();
    } else if (!visited.has(child)) {
      visited.add(child);
      stack.push({ id: child, next: 0 });
    }
  }
  const rank = new Map(postorder.map((id, index) => [id, index]));
  const rpo = [...postorder].reverse();
  const idom = new Map<string, string>([[root, root]]);
  const intersect = (a: string, b: string): string => {
    let x = a;
    let y = b;
    while (x !== y) {
      while ((rank.get(x) ?? 0) < (rank.get(y) ?? 0)) x = idom.get(x) ?? root;
      while ((rank.get(y) ?? 0) < (rank.get(x) ?? 0)) y = idom.get(y) ?? root;
    }
    return x;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of rpo) {
      if (id === root) continue;
      let candidate: string | undefined;
      for (const pred of predecessors(id)) {
        if (!idom.has(pred)) continue;
        candidate = candidate === undefined ? pred : intersect(pred, candidate);
      }
      if (candidate !== undefined && idom.get(id) !== candidate) {
        idom.set(id, candidate);
        changed = true;
      }
    }
  }
  return idom;
}

/** Strongly connected components (Tarjan, iterative), each sorted, in discovery order. */
function components(ids: readonly string[], successors: (id: string) => readonly string[]) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  let counter = 0;
  for (const start of ids) {
    if (index.has(start)) continue;
    const work: { id: string; next: number }[] = [{ id: start, next: 0 }];
    index.set(start, counter);
    low.set(start, counter);
    counter += 1;
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (frame === undefined) break;
      const succ = successors(frame.id);
      const child = succ[frame.next];
      frame.next += 1;
      if (child !== undefined) {
        if (!index.has(child)) {
          index.set(child, counter);
          low.set(child, counter);
          counter += 1;
          stack.push(child);
          onStack.add(child);
          work.push({ id: child, next: 0 });
        } else if (onStack.has(child)) {
          low.set(frame.id, Math.min(low.get(frame.id) ?? 0, index.get(child) ?? 0));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.id, Math.min(low.get(parent.id) ?? 0, low.get(frame.id) ?? 0));
      }
      if (low.get(frame.id) === index.get(frame.id)) {
        const component: string[] = [];
        let member: string | undefined;
        do {
          member = stack.pop();
          if (member !== undefined) {
            onStack.delete(member);
            component.push(member);
          }
        } while (member !== undefined && member !== frame.id);
        result.push(component.sort(compare));
      }
    }
  }
  return result;
}

export function buildCfg(
  model: NormalizedProcedure,
  sourceMap?: RangeResolver,
): { cfg: Cfg; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const nodes = new Map(model.nodes.map((node) => [node.id, node]));
  const nodeIds = [...nodes.keys()].sort(compare);
  const edges: CfgEdge[] = [];
  let dangling = 0;
  for (const edge of model.edges) {
    let valid = true;
    for (const end of [edge.from, edge.to]) {
      if (nodes.has(end)) continue;
      valid = false;
      if (model.excludedNodeIds.has(end)) continue;
      dangling += 1;
      diagnostics.push(
        compilerDiagnostic('DANGLING_EDGE', {
          ...at(`${edge.pointer}/${end === edge.from ? 'from' : 'to'}`),
          params: { edge: edge.id, node: end },
          edgeId: edge.id,
        }),
      );
    }
    if (valid) {
      edges.push({
        id: edge.id,
        from: edge.from,
        to: edge.to,
        kind: edgeKind(edge),
        token: edge.on,
        source: edge,
      });
    }
  }
  const out = new Map<string, CfgEdge[]>(nodeIds.map((id) => [id, []]));
  const into = new Map<string, CfgEdge[]>(nodeIds.map((id) => [id, []]));
  for (const edge of edges) {
    out.get(edge.from)?.push(edge);
    into.get(edge.to)?.push(edge);
  }
  const outgoing = (id: string): readonly CfgEdge[] => out.get(id) ?? [];
  const incoming = (id: string): readonly CfgEdge[] => into.get(id) ?? [];
  const successors = (id: string) => outgoing(id).map((edge) => edge.to);
  const predecessors = (id: string) => incoming(id).map((edge) => edge.from);

  const starts = nodeIds.filter((id) => nodes.get(id)?.type === 'start');
  const entry = starts[0] ?? null;
  if (entry === null) {
    diagnostics.push(compilerDiagnostic('ENTRY_MISSING', at('/steps')));
  }
  for (const extra of starts.slice(1)) {
    const node = nodes.get(extra);
    diagnostics.push(
      compilerDiagnostic('ENTRY_MULTIPLE', {
        ...at(node?.pointer ?? '/steps'),
        params: { id: extra, count: starts.length },
        nodeId: extra,
      }),
    );
  }
  for (const start of starts) {
    for (const edge of incoming(start)) {
      diagnostics.push(
        compilerDiagnostic('ENTRY_HAS_INCOMING', {
          ...at(`${edge.source.pointer}/to`),
          params: { id: start, edge: edge.id },
          edgeId: edge.id,
        }),
      );
    }
  }

  const cycleEdges = new Set<string>();
  for (const component of components(nodeIds, successors)) {
    const members = new Set(component);
    const inner = edges.filter((edge) => members.has(edge.from) && members.has(edge.to));
    const [closing] = inner;
    if (closing === undefined) continue;
    cycleEdges.add(closing.id);
    diagnostics.push(
      compilerDiagnostic('CYCLE_WITHOUT_LOOP_POLICY', {
        ...at(closing.source.pointer),
        params: { edge: closing.id, nodes: component.join(', ') },
        edgeId: closing.id,
      }),
    );
  }

  const idom =
    entry === null ? new Map<string, string>() : dominatorTree(entry, successors, predecessors);
  const ends = nodeIds.filter((id) => nodes.get(id)?.type === 'end');
  const ipdom = dominatorTree(
    EXIT,
    (id) => (id === EXIT ? ends : predecessors(id)),
    (id) => (nodes.get(id)?.type === 'end' ? [...successors(id), EXIT] : successors(id)),
  );

  const order: string[] = [];
  const indegree = new Map(nodeIds.map((id) => [id, 0]));
  for (const edge of edges) {
    if (!cycleEdges.has(edge.id)) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const ready = nodeIds.filter((id) => indegree.get(id) === 0);
  const placed = new Set<string>();
  while (placed.size < nodeIds.length) {
    ready.sort(compare);
    const next = ready.shift() ?? nodeIds.find((id) => !placed.has(id));
    if (next === undefined) break;
    if (placed.has(next)) continue;
    placed.add(next);
    order.push(next);
    for (const edge of outgoing(next)) {
      if (cycleEdges.has(edge.id)) continue;
      const remaining = (indegree.get(edge.to) ?? 0) - 1;
      indegree.set(edge.to, remaining);
      if (remaining === 0 && !placed.has(edge.to)) ready.push(edge.to);
    }
  }

  const reachable = entry === null ? new Set<string>() : bfs([entry], successors);
  const reachesEnd = bfs(ends, predecessors);
  const reachesSuccess = bfs(
    ends.filter((id) => nodes.get(id)?.endOutcome === 'success'),
    predecessors,
  );
  const dominates = (a: string, b: string): boolean => {
    let current: string | undefined = b;
    while (current !== undefined) {
      if (current === a) return true;
      const parent = idom.get(current);
      if (parent === current) return false;
      current = parent;
    }
    return false;
  };
  return {
    cfg: {
      nodes,
      nodeIds,
      edges,
      outgoing,
      incoming,
      entry,
      structureValid: entry !== null && dangling === 0,
      cycleEdges,
      idom,
      ipdom,
      order,
      reachable,
      reachesEnd,
      reachesSuccess,
      dominates,
    },
    diagnostics,
  };
}
