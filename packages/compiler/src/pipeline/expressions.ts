import {
  compileExpression,
  objectOf,
  toDiagnostic,
  type Diagnostic,
  type ExprPosition,
  type ExprType,
  type IRExpr,
  type PdlNode,
  type SourceMap,
  type TypeScope,
} from '@procedureos/pdl';
import type { NormalizedProcedure } from '../normalize/normalize.js';

/**
 * Type-checks every expression site of a procedure (T06-013 checker, sites of design §4.1/§4.2).
 * Results are keyed by the JSON Pointer of the expression; null marks an expression with errors.
 */

export type RuleGuards = ReadonlyMap<
  string,
  { readonly when: IRExpr | null; readonly appliesTo: IRExpr | null }
>;

export type CompiledExpressions = {
  readonly byPointer: ReadonlyMap<string, IRExpr | null>;
  /** Transition guards by edge ID. */
  readonly edgeGuards: ReadonlyMap<string, IRExpr | null>;
  readonly ruleGuards: RuleGuards;
};

export const NO_EXPRESSIONS: CompiledExpressions = {
  byPointer: new Map(),
  edgeGuards: new Map(),
  ruleGuards: new Map(),
};

/** Input bindings and `set` assignments of a node (empty for types without them). */
export function nodeBindings(source: PdlNode): {
  readonly inputs: Readonly<Record<string, string>>;
  readonly set: Readonly<Record<string, string>>;
} {
  if (source.type === 'service_action' || source.type === 'subprocedure') {
    return { inputs: source.inputs ?? {}, set: source.set ?? {} };
  }
  if (source.type === 'compensation') return { inputs: source.inputs ?? {}, set: {} };
  return { inputs: {}, set: {} };
}

/** The `output` root a node's `set` expressions read (design §4.2). */
export function outputScope(scope: TypeScope, nodeId: string): TypeScope {
  const nodes = scope.roots.get('nodes')?.type.fields ?? {};
  const output: ExprType = nodes[nodeId]?.fields?.['output'] ?? objectOf({});
  const roots = new Map(scope.roots);
  roots.set('output', { kind: 'vars', type: output });
  return { roots };
}

export function compileExpressions(
  model: NormalizedProcedure,
  scope: TypeScope,
  sourceMap?: SourceMap,
): { readonly expressions: CompiledExpressions; readonly diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const byPointer = new Map<string, IRExpr | null>();
  type Ids = { edgeId?: string; ruleId?: string; nodeId?: string; obligationId?: string };
  const check = (
    src: string,
    pointer: string,
    position: ExprPosition,
    ids: Ids = {},
    at: TypeScope = scope,
  ): IRExpr | null => {
    const result = compileExpression(src, at, position);
    for (const d of result.diagnostics) {
      diagnostics.push(
        toDiagnostic(d, { pointer, ...(sourceMap === undefined ? {} : { sourceMap }), ...ids }),
      );
    }
    const expr = result.expr ?? null;
    byPointer.set(pointer, expr);
    return expr;
  };

  const edgeGuards = new Map<string, IRExpr | null>();
  for (const edge of model.edges) {
    if (edge.when !== null) {
      edgeGuards.set(
        edge.id,
        check(edge.when, `${edge.pointer}/when`, 'GUARD', { edgeId: edge.id }),
      );
    }
  }
  const ruleGuards = new Map<string, { when: IRExpr | null; appliesTo: IRExpr | null }>();
  for (const rule of model.decisionRules?.rules ?? []) {
    const ids = { ruleId: rule.id };
    ruleGuards.set(rule.id, {
      when: check(rule.when, `${rule.pointer}/when`, 'GUARD', ids),
      appliesTo:
        rule.appliesToWhen === null
          ? null
          : check(rule.appliesToWhen, `${rule.pointer}/appliesTo/when`, 'GUARD', ids),
    });
  }

  for (const node of model.nodes) {
    const source = node.source;
    const ids = { nodeId: node.id };
    const bindings = nodeBindings(source);
    for (const [param, src] of Object.entries(bindings.inputs)) {
      check(src, `${node.pointer}/inputs/${param}`, 'VALUE', ids);
    }
    const at = outputScope(scope, node.id);
    for (const [name, src] of Object.entries(bindings.set)) {
      check(src, `${node.pointer}/set/${name}`, 'VALUE', ids, at);
    }
    if (source.type === 'validation') {
      source.checks.forEach((item, index) => {
        check(item.when, `${node.pointer}/checks/${String(index)}/when`, 'GUARD', ids);
      });
    }
    const assigned = source.type === 'human_task' || source.type === 'evidence_collection';
    if (assigned && source.assignment.fromInput !== undefined) {
      check(source.assignment.fromInput, `${node.pointer}/assignment/fromInput`, 'VALUE', ids);
    }
  }

  const document = model.document;
  for (const [name, output] of Object.entries(document.outputs ?? {})) {
    check(output.from, `/outputs/${name}/from`, 'VALUE');
  }
  for (const [id, obligation] of Object.entries(document.obligations ?? {})) {
    if (obligation.when !== undefined) {
      check(obligation.when, `/obligations/${id}/when`, 'GUARD', { obligationId: id });
    }
  }
  for (const [name, src] of Object.entries(document.qualificationScope?.bindings ?? {})) {
    check(src, `/qualificationScope/bindings/${name}`, 'VALUE');
  }
  const applicability = document.effectivity?.applicability;
  if (applicability !== undefined) check(applicability, '/effectivity/applicability', 'GUARD');

  return { expressions: { byPointer, edgeGuards, ruleGuards }, diagnostics };
}
