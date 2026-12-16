import { CANONICAL_ENUMS, sha256Canonical } from '@procedureos/contracts';
import type { ControlledActionKind, Sha256 } from '@procedureos/contracts';
import type { ExprNode, ExprType } from '@procedureos/pdl';
import { z } from 'zod';
import type { RuntimeExpr } from '../types/env.js';
import type {
  RuntimeCheck,
  RuntimeEdge,
  RuntimeIr,
  RuntimeNode,
  RuntimeObligationDef,
  RuntimeRuleOutcome,
  RuntimeRuleSet,
} from '../types/ir-view.js';

/*
 * The IR adapter (T10-008, S10-DR-004, design §12 P10): validates the fields the runtime reads
 * from the S06 canonical IR (IF-21) and maps them onto `RuntimeIr`. Objects are loose, so a newer
 * minor IR version's additive fields pass; enums are strict, so an unknown node type fails. A
 * missing required field fails closed (`IR_INVALID`); a construct the R1 runtime does not execute
 * (parallel regions, loops, sub-procedures, compensation, `CONDITIONAL` obligations) fails as
 * `IR_UNSUPPORTED` (PRG-DEC-02). The shell maps both to `DEPENDENCY_UNAVAILABLE`.
 */

/** IR major versions this adapter reads. */
export const SUPPORTED_IR_MAJOR = 1;

const UNSUPPORTED_NODE_TYPES = ['parallel_split', 'parallel_join', 'subprocedure', 'compensation'];

const Expr = z.looseObject({
  src: z.string().min(1),
  ast: z.looseObject({ k: z.string() }),
  type: z.looseObject({ kind: z.string(), nullable: z.boolean() }),
  refs: z.array(z.string()),
});

const Outcome = z.looseObject({
  route: z.string().min(1),
  routeClass: z.enum(['PROCEED', 'REVIEW', 'HOLD']),
  permittedDispositions: z.array(z.enum(CANONICAL_ENUMS.QualificationDisposition)),
  activate: z.array(z.string().min(1)),
});

const Rule = z.looseObject({
  id: z.string().min(1),
  order: z.number().int().min(0),
  when: Expr,
  inputs: z.array(
    z.looseObject({
      path: z.string().min(1),
      required: z.boolean(),
      factRoot: z.string().nullable(),
    }),
  ),
  outcomes: z.looseObject({
    TRUE: Outcome,
    FALSE: z.literal('NEXT'),
    UNKNOWN: z.union([z.literal('NEXT'), Outcome]),
  }),
  provenance: z.array(z.string()),
});

const IrInput = z.looseObject({
  irVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  procedure: z.looseObject({ key: z.string().min(1), releaseVersion: z.string().min(1) }),
  inputs: z.array(
    z.looseObject({
      name: z.string().min(1),
      type: z.looseObject({ kind: z.string() }),
      required: z.boolean(),
    }),
  ),
  contextContract: z
    .looseObject({
      ref: z.string().min(1),
      normalized: z.looseObject({ maxAgeSeconds: z.number().int().min(0).optional() }),
    })
    .nullable(),
  contextFacts: z.array(
    z.looseObject({
      root: z.string().min(1),
      fields: z.array(
        z.looseObject({
          name: z.string().min(1),
          type: z.looseObject({ kind: z.string() }),
          required: z.boolean(),
          maxAgeSeconds: z.number().int().nullable(),
        }),
      ),
    }),
  ),
  decisionRules: z
    .looseObject({
      evaluation: z.literal('FIRST_MATCH_IN_DECLARED_ORDER'),
      evaluatedAt: z.array(z.string().min(1)),
      otherwise: Outcome,
      rules: z.array(Rule),
    })
    .nullable(),
  obligations: z.array(
    z.looseObject({
      id: z.string().min(1),
      applicability: z.looseObject({
        kind: z.enum(['ALWAYS', 'ALWAYS_BEFORE_QUALIFICATION', 'ACTIVATED_BY_RULE', 'CONDITIONAL']),
        activatedBy: z.array(z.string()),
      }),
      lifecycle: z.enum(['EXECUTION_GATE', 'QUALIFICATION_CONDITION']),
      satisfiedBy: z.looseObject({
        node: z.string().min(1),
        evidenceContract: z.string().nullable(),
        approvalRole: z.string().nullable(),
      }),
      waivable: z.boolean(),
      provenance: z.array(z.string()),
    }),
  ),
  nodes: z.array(
    z.looseObject({
      id: z.string().min(1),
      type: z.enum(CANONICAL_ENUMS.NodeType),
      controlled: z.boolean(),
      outcomes: z.array(z.string()),
      assignment: z.looseObject({ role: z.string().min(1) }).nullable(),
      config: z.record(z.string(), z.unknown()),
      satisfies: z.array(z.string()),
      checkpoint: z.string().nullable(),
    }),
  ),
  edges: z.array(
    z.looseObject({
      id: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      on: z.string().min(1),
      guard: Expr.nullable(),
      priority: z.number().int().min(0),
      isDefault: z.boolean(),
    }),
  ),
  graph: z.looseObject({
    entry: z.string().min(1),
    loops: z.array(z.unknown()),
    parallelRegions: z.array(z.unknown()),
  }),
  completion: z.looseObject({
    requireFinalDecisionAcknowledgment: z.boolean(),
    requireLinkedOngoingConditionsWithOwnerAndDueDate: z.boolean(),
  }),
});

type IrIn = z.output<typeof IrInput>;

export type IrAdapterIssue = { readonly path: string; readonly message: string };

export type IrAdaptResult =
  | { readonly ok: true; readonly ir: RuntimeIr }
  | {
      readonly ok: false;
      readonly code: 'IR_INVALID' | 'IR_UNSUPPORTED';
      readonly issues: readonly IrAdapterIssue[];
    };

const fail = (code: 'IR_INVALID' | 'IR_UNSUPPORTED', path: string, message: string) =>
  ({ ok: false, code, issues: [{ path, message }] }) as const;

const expr = (e: z.output<typeof Expr>): RuntimeExpr => ({
  src: e.src,
  refs: e.refs,
  ast: e.ast as unknown as ExprNode,
  type: e.type as unknown as ExprType,
});

const outcome = (o: z.output<typeof Outcome>): RuntimeRuleOutcome => ({
  route: o.route,
  routeClass: o.routeClass,
  permittedDispositions: o.permittedDispositions,
  activate: o.activate,
});

function controlledActionOf(node: IrIn['nodes'][number]): ControlledActionKind | null {
  if (node.type === 'approval') return 'APPROVAL_DECISION';
  if (node.checkpoint === 'QUALIFICATION_DECISION') return 'QUALIFICATION_DECISION';
  if (node.checkpoint === 'EXTERNAL_APPLICATION') return 'EXTERNAL_APPLICATION';
  return node.controlled ? 'STEP_COMPLETION' : null;
}

function nodeOf(node: IrIn['nodes'][number]): RuntimeNode {
  const end = node.config['outcome'];
  const evaluate = node.config['evaluate'];
  return {
    id: node.id,
    type: node.type,
    controlledAction: controlledActionOf(node),
    outcomes: node.outcomes,
    satisfies: node.satisfies,
    requiresObligations: [],
    endOutcome:
      node.type === 'end' && (end === 'SUCCESS' || end === 'EXCEPTION' || end === 'FAILURE')
        ? end
        : null,
    decisionMode:
      node.type === 'decision'
        ? evaluate === 'DECISION_RULES'
          ? 'DECISION_RULES'
          : 'CONDITIONS'
        : null,
    assignmentRole: node.assignment?.role ?? null,
    ...(node.type === 'validation' ? { checks: checksOf(node.config['checks']) } : {}),
  };
}

const Check = z.looseObject({ id: z.string().min(1), when: Expr, severity: z.string().optional() });

/** Unreadable checks fail closed: a check that cannot be read never passes. */
function checksOf(raw: unknown): RuntimeCheck[] {
  const parsed = z.array(Check).safeParse(raw ?? []);
  if (!parsed.success) {
    return [{ id: 'unreadable', when: FALSE_EXPR, blocking: true }];
  }
  return parsed.data.map((c) => ({
    id: c.id,
    when: expr(c.when),
    blocking: (c.severity ?? 'error') === 'error',
  }));
}

const FALSE_EXPR: RuntimeExpr = {
  src: 'false',
  refs: [],
  ast: { k: 'lit', t: 'boolean', v: false },
  type: { kind: 'tribool', nullable: false } as unknown as ExprType,
};

function rulesOf(ir: IrIn): RuntimeRuleSet | null {
  const set = ir.decisionRules;
  if (set === null) return null;
  return {
    rulesHash: sha256Canonical(set),
    provenance: `ir:${ir.procedure.key}@${ir.procedure.releaseVersion}`,
    evaluatedAt: set.evaluatedAt,
    rules: [...set.rules]
      .sort((a, b) => a.order - b.order)
      .map((rule) => ({
        id: rule.id,
        when: expr(rule.when),
        inputs: rule.inputs.map((input) => ({
          path: input.path,
          required: input.required,
          factRoot: input.factRoot,
        })),
        onTrue: outcome(rule.outcomes.TRUE),
        onUnknown: rule.outcomes.UNKNOWN === 'NEXT' ? null : outcome(rule.outcomes.UNKNOWN),
        provenance: rule.provenance,
      })),
    otherwise: outcome(set.otherwise),
  };
}

function obligationsOf(ir: IrIn): RuntimeObligationDef[] | IrAdapterIssue {
  const out: RuntimeObligationDef[] = [];
  for (const [i, o] of ir.obligations.entries()) {
    if (o.applicability.kind === 'CONDITIONAL') {
      return { path: `obligations.${String(i)}.applicability.kind`, message: 'CONDITIONAL' };
    }
    out.push({
      key: o.id,
      lifecycle: o.lifecycle,
      applicability: o.applicability.kind,
      activatedBy: o.applicability.activatedBy,
      nodeId: o.satisfiedBy.node,
      evidenceContractRef: o.satisfiedBy.evidenceContract,
      approvalRoleKey: o.satisfiedBy.approvalRole,
      waivable: o.waivable,
      reusePolicy: 'SAME_SUPPORTING_FACTS',
      provenance: o.provenance,
    });
  }
  return out;
}

/** References that must resolve inside the IR; a dangling one fails closed. */
function danglingReference(ir: RuntimeIr): IrAdapterIssue | null {
  const nodes = new Set(ir.nodes.map((n) => n.id));
  const obligations = new Set(ir.obligations.map((o) => o.key));
  if (!nodes.has(ir.entry)) return { path: 'graph.entry', message: ir.entry };
  for (const edge of ir.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
      return { path: `edges.${edge.id}`, message: 'unknown node' };
    }
  }
  for (const o of ir.obligations) {
    if (o.nodeId !== null && !nodes.has(o.nodeId)) {
      return { path: `obligations.${o.key}.satisfiedBy.node`, message: o.nodeId };
    }
  }
  for (const rule of [...(ir.rules?.rules ?? []).map((r) => r.onTrue), ir.rules?.otherwise]) {
    for (const key of rule?.activate ?? []) {
      if (!obligations.has(key)) return { path: 'decisionRules', message: `activates ${key}` };
    }
  }
  for (const nodeId of ir.rules?.evaluatedAt ?? []) {
    if (!nodes.has(nodeId)) return { path: 'decisionRules.evaluatedAt', message: nodeId };
  }
  return null;
}

/**
 * Maps a compiled IR document (JSON as stored with the procedure version) onto `RuntimeIr`.
 * `artifactHash` is the published version's hash the run pins (S10-DR-003).
 */
export function adaptIr(raw: unknown, artifactHash: Sha256): IrAdaptResult {
  const parsed = IrInput.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'IR_INVALID',
      issues: parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    };
  }
  const ir = parsed.data;
  const major = Number(ir.irVersion.split('.')[0]);
  if (major !== SUPPORTED_IR_MAJOR) return fail('IR_UNSUPPORTED', 'irVersion', ir.irVersion);
  if (ir.graph.parallelRegions.length > 0) {
    return fail('IR_UNSUPPORTED', 'graph.parallelRegions', 'parallel regions');
  }
  if (ir.graph.loops.length > 0) return fail('IR_UNSUPPORTED', 'graph.loops', 'loops');
  const unsupported = ir.nodes.find((n) => UNSUPPORTED_NODE_TYPES.includes(n.type));
  if (unsupported !== undefined) {
    return fail('IR_UNSUPPORTED', `nodes.${unsupported.id}.type`, unsupported.type);
  }
  const obligations = obligationsOf(ir);
  if (!Array.isArray(obligations)) {
    return { ok: false, code: 'IR_UNSUPPORTED', issues: [obligations] };
  }
  const edges: RuntimeEdge[] = ir.edges.map((edge) => ({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    on: edge.on,
    guard: edge.guard === null ? null : expr(edge.guard),
    priority: edge.priority,
    isDefault: edge.isDefault,
  }));
  const adapted: RuntimeIr = {
    procedureKey: ir.procedure.key,
    artifactHash,
    entry: ir.graph.entry,
    nodes: ir.nodes.map(nodeOf),
    edges: edges.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1)),
    obligations,
    rules: rulesOf(ir),
    inputs: ir.inputs.map((i) => ({
      name: i.name,
      type: i.type as unknown as ExprType,
      required: i.required,
    })),
    facts: ir.contextFacts.flatMap((fact) =>
      fact.fields.map((field) => ({
        root: fact.root,
        name: field.name,
        type: field.type as unknown as ExprType,
        required: field.required,
        maxAgeSeconds: field.maxAgeSeconds,
      })),
    ),
    contextMaxAgeSeconds: ir.contextContract?.normalized.maxAgeSeconds ?? null,
    completion: {
      requireFinalDecisionAcknowledgment: ir.completion.requireFinalDecisionAcknowledgment,
      requireLinkedOngoingConditions:
        ir.completion.requireLinkedOngoingConditionsWithOwnerAndDueDate,
    },
    contextContractRef: ir.contextContract?.ref ?? null,
  };
  const dangling = danglingReference(adapted);
  return dangling === null
    ? { ok: true, ir: adapted }
    : { ok: false, code: 'IR_INVALID', issues: [dangling] };
}

/** Node lookup the core uses everywhere; IR node IDs are unique (S06 validates). */
export function nodeById(ir: RuntimeIr): ReadonlyMap<string, RuntimeNode> {
  return new Map(ir.nodes.map((node) => [node.id, node]));
}
