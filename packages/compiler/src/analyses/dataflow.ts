import {
  children,
  displayType,
  isAssignable,
  typeOfDecl,
  type Diagnostic,
  type ExprNode,
  type ExprType,
  type IRExpr,
  type RangeResolver,
  type ScopeLookups,
  type TypedDecl,
} from '@procedureos/pdl';
import type { Cfg } from '../cfg/graph.js';
import { compilerDiagnostic } from '../diagnostics.js';
import type { NormalizedProcedure } from '../normalize/normalize.js';
import { nodeBindings, type CompiledExpressions } from '../pipeline/expressions.js';
import type { ActionContent } from '../resolve/environment.js';
import type { Resolution } from '../resolve/resolve.js';

/**
 * Dataflow and binding checks (CMP-005, S06-DR-038, T06-022): node-output dominance, definite
 * assignment of variables, action input bindings, `set`/output types, fact-schema compatibility
 * and declared rule inputs.
 */

export type DataflowInput = {
  readonly model: NormalizedProcedure;
  readonly cfg: Cfg;
  readonly expressions: CompiledExpressions;
  readonly resolution: Resolution;
  readonly sourceMap?: RangeResolver;
};

type Read = { readonly root: 'nodes' | 'vars'; readonly name: string };

function reads(expr: ExprNode, out: Read[] = []): Read[] {
  if (expr.k === 'path' && (expr.root === 'nodes' || expr.root === 'vars')) {
    const [first] = expr.segs;
    if (typeof first === 'string') out.push({ root: expr.root, name: first });
  }
  for (const child of children(expr)) reads(child, out);
  return out;
}

function sameType(a: ExprType, b: ExprType): boolean {
  if (a.kind !== b.kind || a.nullable !== b.nullable) return false;
  const values = (t: ExprType) => [...(t.values ?? [])].sort().join('|');
  if (values(a) !== values(b)) return false;
  if ((a.of === undefined) !== (b.of === undefined)) return false;
  if (a.of !== undefined && b.of !== undefined && !sameType(a.of, b.of)) return false;
  const fa = a.fields ?? {};
  const fb = b.fields ?? {};
  const keys = Object.keys(fa);
  if (keys.length !== Object.keys(fb).length) return false;
  return keys.every((key) => {
    const left = fa[key];
    const right = fb[key];
    return left !== undefined && right !== undefined && sameType(left, right);
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function analyzeDataflow(input: DataflowInput): Diagnostic[] {
  const { model, cfg, expressions, resolution, sourceMap } = input;
  const diagnostics: Diagnostic[] = [];
  const at = (pointer: string) => ({ pointer, ...(sourceMap === undefined ? {} : { sourceMap }) });
  const lookups: ScopeLookups = resolution.lookups;
  const document = model.document;
  const expr = (pointer: string) => expressions.byPointer.get(pointer) ?? null;

  // Variables assigned by each node's `set`.
  const setters = new Map<string, string[]>();
  for (const node of model.nodes) {
    for (const name of Object.keys(nodeBindings(node.source).set)) {
      setters.set(name, [...(setters.get(name) ?? []), node.id]);
    }
  }
  const variables = document.variables ?? {};

  /** Checks reads at a point: strictly after `node`, or on an edge leaving it. */
  const checkReads = (
    compiled: IRExpr | null,
    pointer: string,
    node: string,
    strict: boolean,
    ids: { nodeId?: string; edgeId?: string; ruleId?: string },
  ) => {
    if (compiled === null || !cfg.reachable.has(node)) return;
    const before = (a: string) => cfg.dominates(a, node) && (!strict || a !== node);
    const done = new Set<string>();
    for (const read of reads(compiled.ast)) {
      const key = `${read.root}.${read.name}`;
      if (done.has(key)) continue;
      done.add(key);
      if (read.root === 'nodes') {
        if (!cfg.nodes.has(read.name) || before(read.name)) continue;
        diagnostics.push(
          compilerDiagnostic('NODE_OUTPUT_NOT_DOMINATING', {
            ...at(pointer),
            params: { node: read.name, at: node },
            ...ids,
          }),
        );
        continue;
      }
      const decl = variables[read.name];
      if (decl === undefined || decl.initial !== undefined) continue;
      if ((setters.get(read.name) ?? []).some(before)) continue;
      diagnostics.push(
        compilerDiagnostic('VARIABLE_POSSIBLY_UNASSIGNED', {
          ...at(pointer),
          params: { variable: read.name, at: node },
          severity: decl.nullable === true ? 'WARNING' : 'ERROR',
          ...ids,
        }),
      );
    }
  };

  for (const edge of model.edges) {
    const pointer = `${edge.pointer}/when`;
    checkReads(expr(pointer), pointer, edge.from, false, { edgeId: edge.id });
  }
  const ruleNodes = model.nodes.filter((node) => node.evaluate === 'decisionRules');
  for (const rule of model.decisionRules?.rules ?? []) {
    for (const pointer of [`${rule.pointer}/when`, `${rule.pointer}/appliesTo/when`]) {
      for (const node of ruleNodes)
        checkReads(expr(pointer), pointer, node.id, true, { ruleId: rule.id });
    }
  }

  const mismatch = (pointer: string, name: string, from: ExprType, to: ExprType, ids: object) =>
    compilerDiagnostic('BINDING_TYPE_MISMATCH', {
      ...at(pointer),
      params: { name, actual: displayType(from), expected: displayType(to) },
      ...ids,
    });

  for (const node of model.nodes) {
    const source = node.source;
    const ids = { nodeId: node.id };
    for (const [pointer, compiled] of expressions.byPointer) {
      if (pointer.startsWith(`${node.pointer}/`) && !pointer.includes('/set/')) {
        checkReads(compiled, pointer, node.id, true, ids);
      }
    }
    for (const name of Object.keys(nodeBindings(source).set)) {
      const pointer = `${node.pointer}/set/${name}`;
      const compiled = expr(pointer);
      const decl = variables[name];
      if (compiled === null || decl === undefined) continue;
      const target = typeOfDecl(decl, lookups, decl.nullable === true);
      if (!isAssignable(compiled.type, target)) {
        diagnostics.push(mismatch(pointer, `vars.${name}`, compiled.type, target, ids));
      }
    }
    if (source.type !== 'service_action' && source.type !== 'compensation') continue;
    const content = resolution.entry(source.action)?.content;
    const params = isRecord(content) ? (content as ActionContent).inputs : undefined;
    if (params === undefined) continue;
    const bound = source.inputs ?? {};
    for (const [param, decl] of Object.entries(params)) {
      if (decl.required === true && !Object.hasOwn(bound, param)) {
        diagnostics.push(
          compilerDiagnostic('MISSING_REQUIRED_BINDING', {
            ...at(node.pointer),
            params: { node: node.id, parameter: param, action: source.action },
            fixEdits: [{ pointer: `${node.pointer}/inputs/${param}`, op: 'add', value: '' }],
            ...ids,
          }),
        );
      }
    }
    for (const param of Object.keys(bound)) {
      const pointer = `${node.pointer}/inputs/${param}`;
      const compiled = expr(pointer);
      const decl: (TypedDecl & { readonly required?: boolean }) | undefined = params[param];
      if (compiled === null || decl === undefined) continue;
      const target = typeOfDecl(decl, lookups, decl.required !== true);
      if (!isAssignable(compiled.type, target)) {
        diagnostics.push(mismatch(pointer, param, compiled.type, target, ids));
      }
    }
  }

  for (const [name, output] of Object.entries(document.outputs ?? {})) {
    const pointer = `/outputs/${name}/from`;
    const compiled = expr(pointer);
    if (compiled === null) continue;
    const target = typeOfDecl(output, lookups, output.required !== true);
    if (!isAssignable(compiled.type, target)) {
      diagnostics.push(mismatch(pointer, `outputs.${name}`, compiled.type, target, {}));
    }
  }

  for (const [root, fact] of Object.entries(document.contextFacts ?? {})) {
    const schema = resolution.entry(fact.type)?.content;
    const fields = isRecord(schema) && isRecord(schema['fields']) ? schema['fields'] : undefined;
    if (fields === undefined) continue;
    for (const [field, decl] of Object.entries(fact.fields)) {
      if (field === 'state') continue;
      const declared = typeOfDecl(decl, lookups, false);
      const expected = fields[field];
      const pointer = `/contextFacts/${root}/fields/${field}`;
      const schemaType = isRecord(expected)
        ? typeOfDecl(expected as TypedDecl, lookups, false)
        : undefined;
      if (schemaType !== undefined && sameType(declared, schemaType)) continue;
      diagnostics.push(
        compilerDiagnostic('CONTEXT_FACT_TYPE_INCOMPATIBLE', {
          ...at(pointer),
          params: {
            fact: `${root}.${field}`,
            schema: fact.type,
            declared: displayType(declared),
            expected: schemaType === undefined ? 'no such field' : displayType(schemaType),
          },
        }),
      );
    }
  }

  const roots = Object.entries(document.contextFacts ?? {});
  const qualify = (path: string): string => {
    if (path.includes('.')) return path;
    const owners = roots.filter(([, fact]) => Object.hasOwn(fact.fields, path));
    return owners.length === 1 && owners[0] !== undefined ? `${owners[0][0]}.${path}` : path;
  };
  const sourceRules = document.decisionRules?.rules ?? [];
  for (const rule of model.decisionRules?.rules ?? []) {
    const declared = sourceRules.find((r) => r.id === rule.id)?.inputs;
    const guards = expressions.ruleGuards.get(rule.id);
    const when = guards?.when ?? null;
    if (declared === undefined || when === null) continue;
    const inferred = new Set([...when.contextRefs, ...(guards?.appliesTo?.contextRefs ?? [])]);
    const listed = new Set(declared.map(qualify));
    const same = listed.size === inferred.size && [...listed].every((path) => inferred.has(path));
    if (same) continue;
    const value = [...inferred].sort();
    diagnostics.push(
      compilerDiagnostic('RULE_INPUT_DECLARATION_MISMATCH', {
        ...at(`${rule.pointer}/inputs`),
        params: { rule: rule.id, inferred: value.join(', ') },
        fixEdits: [{ pointer: `${rule.pointer}/inputs`, op: 'replace', value }],
        ruleId: rule.id,
      }),
    );
  }
  return diagnostics;
}
