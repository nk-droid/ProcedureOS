import {
  normalizeOn,
  type DecisionOutcome,
  type NodeType,
  type PdlDocument,
  type PdlNode,
  type Transition,
} from '@procedureos/pdl';
import type { PartialDocument } from '../pipeline/partial.js';

/** Normalization (design §4.1.20, S06-DR-013): defaults applied, items in canonical ID order. */

export type RouteClass = 'PROCEED' | 'REVIEW' | 'HOLD';

export type NormalizedNode = {
  readonly id: string;
  readonly type: NodeType;
  readonly pointer: string;
  readonly controlled: boolean;
  /** Decision nodes only. */
  readonly evaluate: 'conditions' | 'decisionRules' | null;
  readonly evaluation: 'first_match' | 'exclusive' | null;
  /** End nodes only. */
  readonly endOutcome: string | null;
  readonly source: PdlNode;
};

export type NormalizedEdge = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  /** Outcome token, `ROUTE:<R>` normalized. */
  readonly on: string | null;
  readonly when: string | null;
  readonly isDefault: boolean;
  /** Declared, else declaration index × 10. */
  readonly priority: number;
  readonly index: number;
  readonly pointer: string;
  readonly source: Transition;
};

export type NormalizedOutcome = {
  readonly route: string;
  readonly permittedDispositions: readonly string[];
  readonly activate: readonly string[];
};

export type NormalizedRule = NormalizedOutcome & {
  readonly id: string;
  readonly pointer: string;
  readonly when: string;
  readonly appliesToWhen: string | null;
  readonly onUnknown: NormalizedOutcome | null;
};

export type NormalizedDecisionRules = {
  readonly pointer: string;
  readonly rules: readonly NormalizedRule[];
  /** Null when the source omits it (reported by the schema stage). */
  readonly otherwise: NormalizedOutcome | null;
  readonly routeClasses: Readonly<Record<string, RouteClass>>;
  readonly outputType: string;
};

export type NormalizedProcedure = {
  readonly document: PdlDocument;
  readonly nodes: readonly NormalizedNode[];
  readonly edges: readonly NormalizedEdge[];
  readonly decisionRules: NormalizedDecisionRules | null;
  readonly factRoots: readonly string[];
  /** Qualified `<root>.<field>`; null when the contract is referenced, not inline. */
  readonly requiredFacts: readonly string[] | null;
  readonly excludedNodeIds: ReadonlySet<string>;
  readonly incompleteNodeIds: ReadonlySet<string>;
};

/** PDL policy token → IR enum (`execution_gate` → `EXECUTION_GATE`). */
export function irToken(token: string): string {
  return token.toUpperCase();
}

const byId = <T extends { readonly id: string }>(a: T, b: T) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function outcome(source: DecisionOutcome): NormalizedOutcome {
  return {
    route: source.route,
    permittedDispositions: [...source.permittedDispositions],
    activate: [...(source.activate ?? [])],
  };
}

function normalizeNode(node: PdlNode, index: number): NormalizedNode {
  const decision = node.type === 'decision';
  return {
    id: node.id,
    type: node.type,
    pointer: `/steps/${String(index)}`,
    controlled: node.controlled ?? node.type === 'approval',
    evaluate: decision ? (node.evaluate ?? 'conditions') : null,
    evaluation:
      decision && node.evaluate !== 'decisionRules' ? (node.evaluation ?? 'first_match') : null,
    endOutcome: node.type === 'end' ? node.outcome : null,
    source: node,
  };
}

function normalizeEdge(edge: Transition, index: number): NormalizedEdge {
  return {
    id: edge.id,
    from: edge.from,
    to: edge.to,
    on: edge.on === undefined ? null : normalizeOn(edge.on),
    when: edge.when ?? null,
    isDefault: edge.default === true,
    priority: edge.priority ?? index * 10,
    index,
    pointer: `/transitions/${String(index)}`,
    source: edge,
  };
}

/** Qualifies required fact paths as `<root>.<field>` (design §4.1.20). */
export function qualifyFacts(
  document: PdlDocument,
  roots: readonly string[],
  paths?: readonly string[],
): string[] | null {
  const contract = document.contextContract;
  const listed =
    paths ??
    (contract !== undefined && 'requiredFacts' in contract ? contract.requiredFacts : null);
  if (listed === null) return null;
  return listed.map((fact) => {
    if (fact.includes('.')) return fact;
    const owner = roots.find((root) => document.contextFacts?.[root]?.fields[fact] !== undefined);
    return `${owner ?? roots[0] ?? 'context'}.${fact}`;
  });
}

export function normalize(partial: PartialDocument): NormalizedProcedure {
  const { document, indexes } = partial;
  const nodes = document.steps.map((node, i) => normalizeNode(node, indexes.steps[i] ?? i));
  const edges = document.transitions.map((edge, i) =>
    normalizeEdge(edge, indexes.transitions[i] ?? i),
  );
  const block = document.decisionRules;
  let decisionRules: NormalizedDecisionRules | null = null;
  if (block !== undefined) {
    const routeClasses: Record<string, RouteClass> = {};
    for (const [route, routeClass] of Object.entries(block.routeClasses ?? {})) {
      routeClasses[route] = irToken(routeClass) as RouteClass;
    }
    decisionRules = {
      pointer: '/decisionRules',
      rules: block.rules.map((rule, i) => ({
        ...outcome(rule),
        id: rule.id,
        pointer: `/decisionRules/rules/${String(indexes.rules[i] ?? i)}`,
        when: rule.when,
        appliesToWhen: rule.appliesTo?.when ?? null,
        onUnknown: rule.onUnknown === undefined ? null : outcome(rule.onUnknown),
      })),
      otherwise: partial.otherwiseMissing ? null : outcome(block.otherwise),
      routeClasses,
      outputType: block.output.type,
    };
  }
  const factRoots = Object.keys(document.contextFacts ?? {}).sort();
  return {
    document,
    nodes: nodes.sort(byId),
    edges: edges.sort(byId),
    decisionRules,
    factRoots,
    requiredFacts: qualifyFacts(document, factRoots),
    excludedNodeIds: partial.excludedNodeIds,
    incompleteNodeIds: partial.incompleteNodeIds,
  };
}
