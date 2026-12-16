import type { PdlFragment } from '../schema/document.js';
import type { FormDef } from '../schema/forms.js';
import type { PdlNode } from '../schema/nodes/index.js';
import { parseTypeRef, type TypedDecl, type TypeRef } from '../schema/types.js';
import {
  ANY,
  arrayOf,
  DATETIME,
  enumOf,
  objectOf,
  scalar,
  STRING,
  withNullable,
  type ExprType,
} from './types.js';

/** Expression roots and their types (S06-DR-035, T06-013). */

export type RootKind =
  'inputs' | 'vars' | 'nodes' | 'evaluationTime' | 'fact' | 'decision' | 'lambda';

export type ScopeRoot = { readonly kind: RootKind; readonly type: ExprType };

export type TypeScope = { readonly roots: ReadonlyMap<string, ScopeRoot> };

/** Injected resolvers for references the document does not define itself (IF-14, S15, S11). */
export type ScopeLookups = {
  /** The object type of a `schema:<key>@<version>` reference. */
  readonly schema?: (ref: string) => ExprType | undefined;
  /** Field types of a `form:<key>@<version>` reference. */
  readonly form?: (ref: string) => Readonly<Record<string, ExprType>> | undefined;
  /** Output field types of an `action:<key>@<version>` reference. */
  readonly actionOutputs?: (ref: string) => Readonly<Record<string, ExprType>> | undefined;
};

function fromTypeRef(ref: TypeRef, decl: TypedDecl, lookups: ScopeLookups): ExprType {
  switch (ref.kind) {
    case 'array':
      return arrayOf(fromTypeRef(ref.items, decl, lookups));
    case 'schema':
      return lookups.schema?.(`schema:${ref.key}@${ref.version}`) ?? ANY;
    case 'enum':
      return enumOf(decl.values ?? []);
    case 'object':
      return objectOf(fieldTypes(decl.fields ?? {}, lookups, false));
    case 'datetime_utc':
      return scalar('datetime');
    case 'boolean':
      return scalar('boolean', ref.nullable === true);
    case 'string':
    case 'integer':
    case 'decimal':
    case 'duration':
      return scalar(ref.kind);
  }
}

/** The expression type of a declaration (`nullable` forces a nullable result). */
export function typeOfDecl(decl: TypedDecl, lookups: ScopeLookups, nullable: boolean): ExprType {
  const parsed = parseTypeRef(decl.type);
  if (!parsed.ok) return ANY;
  const type = fromTypeRef(parsed.type, decl, lookups);
  return withNullable(type, type.nullable || nullable || decl.nullable === true);
}

function fieldTypes(
  fields: Readonly<Record<string, TypedDecl & { required?: boolean | undefined }>>,
  lookups: ScopeLookups,
  allNullable: boolean,
): Record<string, ExprType> {
  const out: Record<string, ExprType> = {};
  for (const [name, decl] of Object.entries(fields)) {
    out[name] = typeOfDecl(decl, lookups, allNullable || decl.required !== true);
  }
  return out;
}

function formFields(
  form: string | undefined,
  forms: readonly FormDef[],
  lookups: ScopeLookups,
): Record<string, ExprType> | undefined {
  if (form === undefined) return {};
  const local = forms.find((candidate) => candidate.id === form);
  if (local === undefined) {
    const resolved = lookups.form?.(form);
    return resolved === undefined ? undefined : { ...resolved };
  }
  const out: Record<string, ExprType> = {};
  for (const field of local.fields)
    out[field.key] = typeOfDecl(field, lookups, field.required !== true);
  return out;
}

function nodeOutput(node: PdlNode, forms: readonly FormDef[], lookups: ScopeLookups): ExprType {
  const timed = 'timeout' in node && node.timeout !== undefined ? ['TIMED_OUT'] : [];
  const withForm = (form: string | undefined, base: Record<string, ExprType>): ExprType => {
    const fields = formFields(form, forms, lookups);
    return fields === undefined ? ANY : objectOf({ ...fields, ...base });
  };
  if (node.type === 'human_task') {
    return withForm(node.form, {
      outcome: enumOf([...(node.outcomes ?? ['COMPLETED']), ...timed]),
      completedAt: DATETIME,
    });
  }
  if (node.type === 'evidence_collection') {
    return withForm(node.form, { outcome: enumOf(['COMPLETED', 'FAILED']), completedAt: DATETIME });
  }
  if (node.type === 'approval') {
    return withForm(node.form, {
      outcome: enumOf(['APPROVE', 'REJECT', 'REQUEST_CHANGES', ...timed]),
      comment: withNullable(STRING, true),
      decidedAt: DATETIME,
    });
  }
  if (node.type === 'decision') {
    return objectOf(node.evaluate === 'decisionRules' ? { route: STRING } : { branch: STRING });
  }
  if (node.type === 'service_action') {
    const outputs = lookups.actionOutputs?.(node.action);
    return outputs === undefined ? ANY : objectOf({ ...outputs });
  }
  if (node.type === 'validation') return objectOf({ failedChecks: arrayOf(STRING) });
  if (node.type === 'subprocedure') return ANY;
  return objectOf({});
}

/** Builds the roots of design §4.6 from a schema-valid document. */
export function buildTypeScope(document: PdlFragment, lookups: ScopeLookups = {}): TypeScope {
  const roots = new Map<string, ScopeRoot>();
  const inputs: Record<string, ExprType> = {};
  for (const [name, decl] of Object.entries(document.inputs ?? {})) {
    inputs[name] = typeOfDecl(decl, lookups, decl.required !== true);
  }
  roots.set('inputs', { kind: 'inputs', type: objectOf(inputs) });
  const vars: Record<string, ExprType> = {};
  for (const [name, decl] of Object.entries(document.variables ?? {})) {
    vars[name] = typeOfDecl(decl, lookups, false);
  }
  roots.set('vars', { kind: 'vars', type: objectOf(vars) });
  const nodes: Record<string, ExprType> = {};
  const forms = document.forms ?? [];
  for (const node of document.steps ?? []) {
    nodes[node.id] = objectOf({ output: nodeOutput(node, forms, lookups) }, true);
  }
  roots.set('nodes', { kind: 'nodes', type: objectOf(nodes) });
  roots.set('evaluationTime', { kind: 'evaluationTime', type: DATETIME });
  for (const [name, fact] of Object.entries(document.contextFacts ?? {})) {
    const fields = fieldTypes(fact.fields, lookups, true);
    const state = fact.fields['state'];
    if (state !== undefined) fields['state'] = typeOfDecl(state, lookups, false);
    roots.set(name, { kind: 'fact', type: objectOf(fields) });
  }
  const output = document.decisionRules?.output;
  if (output !== undefined) {
    const resolved = lookups.schema?.(output.type);
    const fallback = objectOf(Object.fromEntries(output.fields.map((field) => [field, ANY])));
    roots.set(output.name, { kind: 'decision', type: resolved ?? fallback });
  }
  return { roots };
}

/** A scope from explicit roots (tests, runtime-side checks). */
export function scopeOf(roots: Readonly<Record<string, ScopeRoot>>): TypeScope {
  return { roots: new Map(Object.entries(roots)) };
}
