import fc from 'fast-check';
import type { ActivatedObligation, NodeType, Sha256 } from '@procedureos/contracts';
import { NO_SUPPORTING_FACTS } from '../../src/obligations/compatibility.js';
import type {
  RuntimeEdge,
  RuntimeIr,
  RuntimeNode,
  RuntimeObligationDef,
} from '../../src/types/ir-view.js';
import { ARTIFACT_HASH } from './reference.js';

/*
 * Generated single-token procedures for the property suite and the benchmark: a DAG from `start`
 * through human, evidence, approval and decision nodes (condition guards over `inputs.flag`, or
 * the rule-routed decision `routeNode`) to `end` nodes, with execution gates on some work nodes.
 */

export const ROUTES = ['A', 'B'] as const;
const MIDDLE: readonly NodeType[] = [
  'human_task',
  'evidence_collection',
  'approval',
  'decision',
  'decision',
];
const OUTCOMES: Partial<Record<NodeType, readonly string[]>> = {
  evidence_collection: ['COMPLETED', 'FAILED'],
  approval: ['APPROVE', 'REJECT', 'REQUEST_CHANGES'],
};

const flagGuard = (value: boolean) => ({
  src: `inputs.flag == ${String(value)}`,
  refs: ['inputs.flag'],
  ast: {
    k: 'cmp',
    op: '==',
    l: { k: 'path', root: 'inputs', segs: ['flag'] },
    r: { k: 'lit', t: 'boolean', v: value },
  },
  type: { kind: 'tribool', nullable: false },
});

export type IrShape = {
  readonly kinds: readonly number[];
  readonly targets: readonly number[];
  readonly gates: readonly boolean[];
  readonly waivable: readonly boolean[];
  readonly ends: number;
};

export const irShape: fc.Arbitrary<IrShape> = fc.record({
  kinds: fc.array(fc.nat(MIDDLE.length - 1), { minLength: 1, maxLength: 14 }),
  targets: fc.array(fc.nat(1000), { minLength: 64, maxLength: 64 }),
  gates: fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }),
  waivable: fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }),
  ends: fc.integer({ min: 1, max: 3 }),
});

/** Builds a DAG IR; every edge points forward, so the token always reaches an end. */
export function buildIr(shape: IrShape): RuntimeIr {
  const middle = shape.kinds.map((k) => MIDDLE[k] ?? 'human_task');
  const ends = Array.from({ length: shape.ends }, (_, i) => i);
  const ids = [
    'start',
    ...middle.map((_, i) => `n${String(i)}`),
    ...ends.map((i) => `end${String(i)}`),
  ];
  const ruledNode: { id: string | null } = { id: null };
  const nodes: RuntimeNode[] = ids.map((id, i) => {
    const type: NodeType =
      i === 0 ? 'start' : i > middle.length ? 'end' : (middle[i - 1] ?? 'human_task');
    const ruled = type === 'decision' && ruledNode.id === null && i % 2 === 1;
    if (ruled) ruledNode.id = id;
    return {
      id,
      type,
      controlledAction: type === 'approval' ? 'APPROVAL_DECISION' : null,
      outcomes:
        type === 'decision' && ruled ? ROUTES.map((r) => `ROUTE:${r}`) : (OUTCOMES[type] ?? []),
      satisfies: [],
      requiresObligations: [],
      endOutcome:
        type === 'end'
          ? ((['SUCCESS', 'EXCEPTION', 'FAILURE'] as const)[(i - middle.length - 1) % 3] ??
            'SUCCESS')
          : null,
      decisionMode: type === 'decision' ? (ruled ? 'DECISION_RULES' : 'CONDITIONS') : null,
      assignmentRole: type === 'approval' || type === 'human_task' ? 'quality' : null,
    };
  });
  let pick = 0;
  const later = (i: number) => {
    const span = ids.length - i - 1;
    const t = shape.targets[pick % shape.targets.length] ?? 0;
    pick += 1;
    return ids[i + 1 + (t % span)] ?? 'end0';
  };
  const edges: RuntimeEdge[] = [];
  const edge = (from: string, to: string, on: string, extra: Partial<RuntimeEdge> = {}) =>
    edges.push({
      id: `e${String(edges.length)}`,
      from,
      to,
      on,
      guard: null,
      priority: edges.length,
      isDefault: false,
      ...extra,
    });
  nodes.forEach((node, i) => {
    if (node.type === 'end') return;
    if (node.decisionMode === 'DECISION_RULES') {
      for (const route of ROUTES) edge(node.id, later(i), `ROUTE:${route}`);
    } else if (node.decisionMode === 'CONDITIONS') {
      edge(node.id, later(i), 'GUARD', { guard: flagGuard(true) as RuntimeEdge['guard'] });
      edge(node.id, later(i), 'GUARD', { guard: flagGuard(false) as RuntimeEdge['guard'] });
    } else if (node.outcomes.length > 0) {
      for (const outcome of node.outcomes) edge(node.id, later(i), outcome);
    } else {
      edge(node.id, later(i), 'NEXT');
    }
  });
  const obligations: RuntimeObligationDef[] = nodes
    .filter(
      (n, i) =>
        n.type === 'evidence_collection' ||
        (n.type === 'human_task' && shape.gates[i % 16] === true),
    )
    .map((n, i) => ({
      key: `gate${String(i)}`,
      lifecycle: 'EXECUTION_GATE',
      applicability: 'ACTIVATED_BY_RULE',
      activatedBy: ['rule'],
      nodeId: n.id,
      evidenceContractRef: n.type === 'evidence_collection' ? 'evidence:generated@1.0.0' : null,
      approvalRoleKey: null,
      waivable: shape.waivable[i % 16] === true,
      reusePolicy: 'SAME_SUPPORTING_FACTS',
      provenance: [],
    }));
  return {
    procedureKey: 'generated',
    artifactHash: ARTIFACT_HASH,
    entry: 'start',
    nodes,
    edges,
    obligations,
    rules:
      ruledNode.id === null
        ? null
        : {
            rulesHash: `sha256:${'b'.repeat(64)}` as Sha256,
            provenance: 'ir:generated@1.0.0',
            evaluatedAt: [ruledNode.id],
            rules: [],
            otherwise: {
              route: 'A',
              routeClass: 'PROCEED',
              permittedDispositions: [],
              activate: [],
            },
          },
    inputs: [{ name: 'flag', type: { kind: 'boolean', nullable: true }, required: false }],
    facts: [],
    contextMaxAgeSeconds: null,
    completion: {
      requireFinalDecisionAcknowledgment: false,
      requireLinkedOngoingConditions: false,
    },
    contextContractRef: null,
  };
}

/** The activation record of `key` for a generated decision. */
export function activation(
  ir: RuntimeIr,
  key: string,
  valuesHash = NO_SUPPORTING_FACTS,
): ActivatedObligation {
  const def = ir.obligations.find((o) => o.key === key);
  return {
    key,
    ruleId: 'rule',
    supportingFacts: { inputNames: [], factIds: [], valuesHash, snapshotId: null },
    governingSource: { ruleProvenance: 'ir:generated@1.0.0' },
    lifecycle: def?.lifecycle ?? 'EXECUTION_GATE',
  };
}

/** A linear 500-node procedure of human steps for the benchmark. */
export function chainIr(size: number): RuntimeIr {
  const kinds = Array.from({ length: size - 2 }, () => 0);
  const ir = buildIr({ kinds, targets: [0], gates: [], waivable: [], ends: 1 });
  return ir;
}
