import {
  CANONICAL_ENUMS,
  canonicalize,
  sha256Of,
  type DiffClass,
  type NodeMappingClass,
  type Sha256,
} from '@procedureos/contracts';
import type { IRNode, ProcedureIR } from '../ir/ir.schema.js';

/**
 * Semantic diff of two IRs of one procedure (IF-22; design §5.5–5.6, S06-DR-063…066; T06-039).
 * Pure and deterministic. Expressions compare in canonical AST form (`and`/`or` flattened and
 * operand-sorted), edges by their priority rank among siblings, so a source reordering that
 * keeps the routing is no change. Materiality is advisory: `material: false` means no
 * execution-semantic change was detected, not that review may be skipped.
 */

export type DiffSide = {
  readonly key: string;
  readonly releaseVersion: string;
  readonly irHash: Sha256;
  readonly semanticHash: Sha256;
};

export type DiffChange = {
  /** sha256 of class|kind|id|path, 16 hex characters (S06-DR-066). */
  readonly id: string;
  readonly class: DiffClass;
  readonly material: boolean;
  readonly detail: string;
  readonly subject: { readonly kind: string; readonly id: string };
  /** JSON Pointer into the IR, by element ID rather than index. */
  readonly path: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly materialityReason: string;
  /** Source clause anchors of the subject on each side. */
  readonly provenance: { readonly from: readonly string[]; readonly to: readonly string[] };
};

export type NodeMapping = {
  readonly from: string | null;
  readonly to: string | null;
  readonly class: NodeMappingClass;
};

export type SemanticDiff = {
  readonly from: DiffSide;
  readonly to: DiffSide;
  /** No change beyond `DISPLAY_ONLY` (equal semantic hashes imply it). */
  readonly identical: boolean;
  readonly material: boolean;
  readonly changes: readonly DiffChange[];
  readonly nodeMapping: readonly NodeMapping[];
  readonly counts: Readonly<Record<DiffClass, number>>;
};

export type SemanticDiffResult =
  | { readonly ok: true; readonly diff: SemanticDiff }
  | {
      readonly ok: false;
      readonly code: 'VALIDATION_FAILED';
      readonly reason: 'KEY_MISMATCH' | 'IR_MAJOR_MISMATCH';
    };

type Json = unknown;
type Rec = Readonly<Record<string, Json>>;

const isRecord = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const DISPLAY_FIELDS = new Set(['name', 'label', 'description', 'provenance', 'rationale']);
const REASON = {
  display: 'labels, descriptions and provenance do not change execution semantics',
  semantic: 'changes execution semantics (design §5.6)',
  additiveInput: 'additive optional input not referenced by any expression',
  dependencyUnchanged: 'the dependency content hash is unchanged',
  dependencyChanged: 'the dependency content hash changed',
} as const;

/* ---------- canonical comparison ---------- */

function canonicalAst(node: Json): Json {
  if (Array.isArray(node)) return node.map(canonicalAst);
  if (!isRecord(node)) return node;
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(node)) out[key] = canonicalAst(value);
  const kind = node['k'];
  if ((kind === 'and' || kind === 'or') && Array.isArray(out['es'])) {
    const flat = (out['es'] as Json[]).flatMap((e) =>
      isRecord(e) && e['k'] === kind && Array.isArray(e['es']) ? (e['es'] as Json[]) : [e],
    );
    out['es'] = flat
      .map((e) => [canonicalize(e), e] as const)
      .sort(([a], [b]) => byKey(a, b))
      .map(([, e]) => e);
  }
  return out;
}

const isExpr = (value: Rec) => typeof value['src'] === 'string' && isRecord(value['ast']);

/** The comparable form: expressions reduce to their canonical AST and type. */
function canonical(value: Json): Json {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isRecord(value)) return value;
  if (isExpr(value)) return { ast: canonicalAst(value['ast']), type: value['type'] };
  const out: Record<string, Json> = {};
  for (const [key, inner] of Object.entries(value)) out[key] = canonical(inner);
  return out;
}

const same = (a: Json, b: Json) => canonicalize(canonical(a)) === canonicalize(canonical(b));

/* ---------- classification ---------- */

type Classifier = (field: string, element: Rec | null) => DiffClass;
const always =
  (cls: DiffClass): Classifier =>
  () =>
    cls;

function nodeFieldClass(field: string, node: Rec | null): DiffClass {
  const type = node?.['type'];
  if (field === 'replaces') return 'DISPLAY_ONLY';
  if (field === 'assignment') return 'ASSIGNMENT_CHANGED';
  if (field === 'controlled') return 'APPROVAL_POLICY_CHANGED';
  if (field === 'outcomes') return 'CONDITION_CHANGED';
  if (field === 'evidence') return 'EVIDENCE_CHANGED';
  if (field === 'satisfies') return 'OBLIGATION_CHANGED';
  if (field === 'checkpoint') return 'CONTEXT_CONTRACT_CHANGED';
  if (field === 'timeout' || field === 'onFailure' || field === 'due') {
    return 'EXCEPTION_PATH_CHANGED';
  }
  if (field === 'config') {
    if (type === 'approval') return 'APPROVAL_POLICY_CHANGED';
    if (type === 'decision') return 'RULE_CHANGED';
    if (type === 'validation') return 'CONDITION_CHANGED';
    if (type === 'human_task' || type === 'evidence_collection') return 'IO_SCHEMA_CHANGED';
    return 'ACTION_CHANGED';
  }
  if (field === 'inputs' || field === 'set') {
    return type === 'service_action' ? 'ACTION_CHANGED' : 'IO_SCHEMA_CHANGED';
  }
  return 'ACTION_CHANGED';
}

function policyFieldClass(field: string): DiffClass {
  if (field === 'waivers') return 'APPROVAL_POLICY_CHANGED';
  if (
    field === 'defaultLifecycle' ||
    field === 'obligationRetirement' ||
    field === 'preserveOriginalDecision'
  ) {
    return 'OBLIGATION_CHANGED';
  }
  return 'ASSIGNMENT_CHANGED';
}

/** Rules and the fallback outcome: dispositions are their own class. */
function ruleFieldClass(field: string): DiffClass {
  return field === 'permittedDispositions' ? 'DISPOSITION_POLICY_CHANGED' : 'RULE_CHANGED';
}

type Section = {
  readonly field: keyof ProcedureIR;
  readonly kind: string;
  readonly classify: Classifier;
  /** Arrays: the element key. */
  readonly key?: (element: Rec) => string;
  readonly detail?: string;
};

const keyOf =
  (field: string) =>
  (element: Rec): string =>
    String(element[field]);

const SECTIONS: readonly Section[] = [
  { field: 'procedure', kind: 'procedure', classify: always('DISPLAY_ONLY') },
  { field: 'inputs', kind: 'input', classify: always('IO_SCHEMA_CHANGED'), key: keyOf('name') },
  { field: 'outputs', kind: 'output', classify: always('IO_SCHEMA_CHANGED'), key: keyOf('name') },
  {
    field: 'variables',
    kind: 'variable',
    classify: always('IO_SCHEMA_CHANGED'),
    key: keyOf('name'),
  },
  { field: 'roles', kind: 'role', classify: always('ASSIGNMENT_CHANGED'), key: keyOf('key') },
  { field: 'policies', kind: 'policy', classify: policyFieldClass },
  { field: 'evaluationContext', kind: 'context', classify: always('CONTEXT_CONTRACT_CHANGED') },
  { field: 'qualificationScope', kind: 'scope', classify: always('SCOPE_CHANGED') },
  { field: 'contextContract', kind: 'context', classify: always('CONTEXT_CONTRACT_CHANGED') },
  {
    field: 'contextFacts',
    kind: 'context',
    classify: always('CONTEXT_CONTRACT_CHANGED'),
    key: keyOf('root'),
  },
  {
    field: 'obligations',
    kind: 'obligation',
    classify: always('OBLIGATION_CHANGED'),
    key: keyOf('id'),
  },
  {
    field: 'evidenceRequirements',
    kind: 'evidence',
    classify: always('EVIDENCE_CHANGED'),
    key: keyOf('id'),
  },
  {
    field: 'evidenceContracts',
    kind: 'evidence',
    classify: always('EVIDENCE_CHANGED'),
    key: keyOf('ref'),
  },
  { field: 'forms', kind: 'form', classify: always('IO_SCHEMA_CHANGED'), key: keyOf('ref') },
  {
    field: 'checkpoints',
    kind: 'context',
    classify: always('CONTEXT_CONTRACT_CHANGED'),
    key: keyOf('kind'),
  },
  {
    field: 'onMaterialContextChange',
    kind: 'context',
    classify: always('CONTEXT_CONTRACT_CHANGED'),
  },
  {
    field: 'restrictionPolicy',
    kind: 'policy',
    classify: always('DISPOSITION_POLICY_CHANGED'),
  },
  {
    field: 'decisionAuthority',
    kind: 'policy',
    classify: always('DISPOSITION_POLICY_CHANGED'),
  },
  { field: 'completion', kind: 'completion', classify: always('COMPLETION_CHANGED') },
  {
    field: 'changeResponsePolicy',
    kind: 'effectivity',
    classify: always('EFFECTIVITY_CHANGED'),
    detail: 'CHANGE_RESPONSE_POLICY',
  },
  { field: 'effectivity', kind: 'effectivity', classify: always('EFFECTIVITY_CHANGED') },
  {
    field: 'exceptions',
    kind: 'exception',
    classify: always('EXCEPTION_PATH_CHANGED'),
    key: keyOf('id'),
  },
  { field: 'sla', kind: 'sla', classify: always('EXCEPTION_PATH_CHANGED') },
  { field: 'labels', kind: 'label', classify: always('DISPLAY_ONLY') },
  { field: 'provenance', kind: 'provenance', classify: always('DISPLAY_ONLY'), key: keyOf('id') },
];

/* ---------- change collection ---------- */

type Draft = Omit<DiffChange, 'id' | 'provenance'>;

class Collector {
  readonly changes: Draft[] = [];

  add(
    cls: DiffClass,
    subject: Draft['subject'],
    path: string,
    before: Json,
    after: Json,
    detail: string,
    material?: { readonly value: boolean; readonly reason: string },
  ): void {
    const display = cls === 'DISPLAY_ONLY';
    this.changes.push({
      class: cls,
      material: material?.value ?? !display,
      detail,
      subject,
      path,
      before: before ?? null,
      after: after ?? null,
      materialityReason: material?.reason ?? (display ? REASON.display : REASON.semantic),
    });
  }

  /** Field by field; display fields of any element are `DISPLAY_ONLY`. */
  fields(
    before: Rec,
    after: Rec,
    subject: Draft['subject'],
    path: string,
    classify: Classifier,
    detail: string,
  ): void {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(byKey);
    for (const field of keys) {
      if (same(before[field], after[field])) continue;
      const cls = DISPLAY_FIELDS.has(field) ? 'DISPLAY_ONLY' : classify(field, after);
      this.add(cls, subject, `${path}/${field}`, before[field], after[field], detail || 'MODIFIED');
    }
  }
}

function keyed(values: Json, key: (element: Rec) => string): Map<string, Rec> {
  const out = new Map<string, Rec>();
  if (!Array.isArray(values)) return out;
  for (const value of values) if (isRecord(value)) out.set(key(value), value);
  return out;
}

/** Every `inputs.<name>` an expression of the IR reads. */
function referencedInputs(ir: ProcedureIR): Set<string> {
  const found = new Set<string>();
  const walk = (value: Json): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!isRecord(value)) return;
    if (isExpr(value) && Array.isArray(value['refs'])) {
      for (const ref of value['refs']) {
        if (typeof ref === 'string' && ref.startsWith('inputs.')) {
          found.add(ref.slice('inputs.'.length).split('.')[0] ?? '');
        }
      }
    }
    Object.values(value).forEach(walk);
  };
  walk({ ...ir, inputs: [] });
  return found;
}

function compareSection(section: Section, from: ProcedureIR, to: ProcedureIR, out: Collector) {
  const before: Json = from[section.field];
  const after: Json = to[section.field];
  if (same(before, after)) return;
  const detail = section.detail ?? '';
  const path = `/${section.field}`;
  if (section.key === undefined) {
    const subject = { kind: section.kind, id: section.field };
    if (isRecord(before) && isRecord(after)) {
      out.fields(before, after, subject, path, section.classify, detail);
    } else {
      const cls = section.classify(section.field, null);
      out.add(cls, subject, path, before, after, detail || (before === null ? 'ADDED' : 'REMOVED'));
    }
    return;
  }
  const left = keyed(before, section.key);
  const right = keyed(after, section.key);
  const referenced = section.field === 'inputs' ? referencedInputs(to) : new Set<string>();
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort(byKey)) {
    const a = left.get(id) ?? null;
    const b = right.get(id) ?? null;
    const subject = { kind: section.kind, id };
    const at = `${path}/${id}`;
    if (a !== null && b !== null) {
      out.fields(a, b, subject, at, section.classify, detail);
      continue;
    }
    const cls = section.classify(section.field, b ?? a);
    const additiveInput =
      section.field === 'inputs' && b !== null && b['required'] === false && !referenced.has(id);
    out.add(
      cls,
      subject,
      at,
      a,
      b,
      detail || (a === null ? 'ADDED' : 'REMOVED'),
      additiveInput ? { value: false, reason: REASON.additiveInput } : undefined,
    );
  }
}

function compareRules(from: ProcedureIR, to: ProcedureIR, out: Collector) {
  const a = from.decisionRules as Rec | null;
  const b = to.decisionRules as Rec | null;
  if (same(a, b)) return;
  const subject = { kind: 'rule', id: 'decisionRules' };
  if (a === null || b === null) {
    out.add('RULE_CHANGED', subject, '/decisionRules', a, b, a === null ? 'ADDED' : 'REMOVED');
    return;
  }
  const { rules: rulesA, otherwise: otherwiseA, ...restA } = a;
  const { rules: rulesB, otherwise: otherwiseB, ...restB } = b;
  out.fields(restA, restB, subject, '/decisionRules', always('RULE_CHANGED'), '');
  if (isRecord(otherwiseA) && isRecord(otherwiseB)) {
    out.fields(otherwiseA, otherwiseB, subject, '/decisionRules/otherwise', ruleFieldClass, '');
  }
  const left = keyed(rulesA, keyOf('id'));
  const right = keyed(rulesB, keyOf('id'));
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort(byKey)) {
    const ra = left.get(id) ?? null;
    const rb = right.get(id) ?? null;
    const at = `/decisionRules/rules/${id}`;
    const ruleSubject = { kind: 'rule', id };
    if (ra === null || rb === null) {
      out.add('RULE_CHANGED', ruleSubject, at, ra, rb, ra === null ? 'ADDED' : 'REMOVED');
      continue;
    }
    const { outcomes: oa, ...fa } = ra;
    const { outcomes: ob, ...fb } = rb;
    out.fields(fa, fb, ruleSubject, at, always('RULE_CHANGED'), '');
    const outcomesA = isRecord(oa) ? oa : {};
    const outcomesB = isRecord(ob) ? ob : {};
    for (const name of [...new Set([...Object.keys(outcomesA), ...Object.keys(outcomesB)])]) {
      const xa = outcomesA[name];
      const xb = outcomesB[name];
      if (isRecord(xa) && isRecord(xb)) {
        out.fields(xa, xb, ruleSubject, `${at}/outcomes/${name}`, ruleFieldClass, '');
      } else if (!same(xa, xb)) {
        out.add('RULE_CHANGED', ruleSubject, `${at}/outcomes/${name}`, xa, xb, 'MODIFIED');
      }
    }
  }
}

/** Edges keyed by ID (fallback from|on|to); priority compares as the rank among siblings. */
function rankedEdges(ir: ProcedureIR): Map<string, Rec> {
  const siblings = new Map<string, ProcedureIR['edges'][number][]>();
  for (const edge of ir.edges) siblings.set(edge.from, [...(siblings.get(edge.from) ?? []), edge]);
  const out = new Map<string, Rec>();
  for (const group of siblings.values()) {
    const ordered = [...group].sort((x, y) => x.priority - y.priority || byKey(x.id, y.id));
    ordered.forEach((edge, rank) => {
      const key = edge.id === '' ? `${edge.from}|${edge.on}|${edge.to}` : edge.id;
      out.set(key, { ...edge, priority: rank });
    });
  }
  return out;
}

function compareEdges(from: ProcedureIR, to: ProcedureIR, out: Collector) {
  const left = rankedEdges(from);
  const right = rankedEdges(to);
  for (const id of [...new Set([...left.keys(), ...right.keys()])].sort(byKey)) {
    const a = left.get(id) ?? null;
    const b = right.get(id) ?? null;
    const subject = { kind: 'edge', id };
    if (a !== null && b !== null) {
      out.fields(a, b, subject, `/edges/${id}`, always('CONDITION_CHANGED'), '');
    } else {
      out.add('CONDITION_CHANGED', subject, `/edges/${id}`, a, b, a === null ? 'ADDED' : 'REMOVED');
    }
  }
}

function compareDependencies(from: ProcedureIR, to: ProcedureIR, out: Collector) {
  const groups = [
    ['refs', keyOf('ref'), 'contentHash'],
    ['imports', keyOf('package'), 'integrity'],
    ['procedures', keyOf('ref'), 'artifactHash'],
  ] as const;
  for (const [field, key, hashField] of groups) {
    const left = keyed(from.dependencies[field], key);
    const right = keyed(to.dependencies[field], key);
    for (const id of [...new Set([...left.keys(), ...right.keys()])].sort(byKey)) {
      const a = left.get(id) ?? null;
      const b = right.get(id) ?? null;
      if (same(a, b)) continue;
      const changed = a?.[hashField] !== b?.[hashField];
      out.add(
        'DEPENDENCY_CHANGED',
        { kind: 'dependency', id },
        `/dependencies/${field}/${id}`,
        a,
        b,
        a === null ? 'ADDED' : b === null ? 'REMOVED' : 'MODIFIED',
        {
          value: changed,
          reason: changed ? REASON.dependencyChanged : REASON.dependencyUnchanged,
        },
      );
    }
  }
}

/* ---------- node mapping ---------- */

/** A node without the fields that only name it. */
const identity = (node: IRNode): Rec =>
  Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'id' && key !== 'replaces'));

function mapNodes(from: ProcedureIR, to: ProcedureIR, out: Collector): NodeMapping[] {
  const left = new Map(from.nodes.map((node) => [node.id, node]));
  const right = new Map(to.nodes.map((node) => [node.id, node]));
  const mapping: NodeMapping[] = [];
  /** New nodes replacing old ones that are gone, with the old nodes they replace. */
  const replacing: { readonly node: IRNode; readonly olds: readonly IRNode[] }[] = [];
  const replacedBy = new Map<string, IRNode[]>();
  for (const node of to.nodes) {
    if (left.has(node.id)) continue;
    const olds = node.replaces.flatMap((id) => {
      const old = left.get(id);
      return old === undefined || right.has(id) ? [] : [old];
    });
    if (olds.length === 0) continue;
    replacing.push({ node, olds });
    for (const old of olds) replacedBy.set(old.id, [...(replacedBy.get(old.id) ?? []), node]);
  }
  const replacingIds = new Set(replacing.map((r) => r.node.id));
  const subjectOf = (id: string) => ({ kind: 'node', id });
  const summary = (node: IRNode) => ({ id: node.id, type: node.type });
  const removed = (node: IRNode, detail: string) => {
    out.add('NODE_REMOVED', subjectOf(node.id), `/nodes/${node.id}`, summary(node), null, detail);
  };
  const added = (node: IRNode, detail: string) => {
    out.add('NODE_ADDED', subjectOf(node.id), `/nodes/${node.id}`, null, summary(node), detail);
  };

  for (const node of from.nodes) {
    const next = right.get(node.id);
    if (next === undefined) continue;
    if (next.type !== node.type) {
      mapping.push({ from: node.id, to: node.id, class: 'INCOMPATIBLE' });
      removed(node, 'INCOMPATIBLE');
      added(next, 'INCOMPATIBLE');
      continue;
    }
    const changed = !same(node, next);
    mapping.push({ from: node.id, to: node.id, class: changed ? 'MODIFIED' : 'UNCHANGED' });
    if (changed) {
      out.fields(node, next, subjectOf(node.id), `/nodes/${node.id}`, nodeFieldClass, '');
    }
  }
  const retired = new Map<string, string>();
  for (const { node, olds } of replacing) {
    const [only] = olds;
    const split = only !== undefined && (replacedBy.get(only.id) ?? []).length >= 2;
    if (olds.length >= 2 || split) {
      const cls = olds.length >= 2 ? 'MERGED' : 'SPLIT';
      for (const old of olds) {
        mapping.push({ from: old.id, to: node.id, class: cls });
        retired.set(old.id, cls);
      }
      added(node, cls);
    } else if (only !== undefined) {
      // One-to-one replacement: a renamed node, compared field by field under its new ID.
      mapping.push({ from: only.id, to: node.id, class: 'MODIFIED' });
      retired.set(only.id, 'RENAMED');
      out.fields(
        identity(only),
        identity(node),
        subjectOf(node.id),
        `/nodes/${node.id}`,
        nodeFieldClass,
        'RENAMED',
      );
    }
  }
  for (const node of from.nodes) {
    const why = retired.get(node.id);
    if (why === 'SPLIT' || why === 'MERGED') removed(node, why);
  }
  for (const node of to.nodes) {
    if (!left.has(node.id) && !replacingIds.has(node.id)) {
      mapping.push({ from: null, to: node.id, class: 'ADDED' });
      added(node, 'ADDED');
    }
  }
  for (const node of from.nodes) {
    if (!right.has(node.id) && !retired.has(node.id)) {
      mapping.push({ from: node.id, to: null, class: 'REMOVED' });
      removed(node, 'REMOVED');
    }
  }
  return mapping.sort((x, y) => byKey(x.from ?? '', y.from ?? '') || byKey(x.to ?? '', y.to ?? ''));
}

/* ---------- entry point ---------- */

const PROVENANCE_KINDS: Readonly<Record<string, string>> = {
  node: 'node',
  edge: 'edge',
  rule: 'rule',
  obligation: 'obligation',
  evidence: 'evidence',
  role: 'role',
  input: 'input',
  policy: 'policy',
};

function anchorsOf(ir: ProcedureIR, subject: Draft['subject']): string[] {
  const kind = PROVENANCE_KINDS[subject.kind];
  if (kind === undefined) return [];
  const anchors = ir.provenance
    .filter((entry) => entry.target.kind === kind && entry.target.id === subject.id)
    .flatMap((entry) => entry.clauses.map((clause) => clause.anchor));
  return [...new Set(anchors)].sort(byKey);
}

const sideOf = (ir: ProcedureIR): DiffSide => ({
  key: ir.procedure.key,
  releaseVersion: ir.procedure.releaseVersion,
  irHash: ir.hashes.irHash as Sha256,
  semanticHash: ir.hashes.semanticHash as Sha256,
});

const major = (version: string) => version.split('.')[0];

export function semanticDiff(from: ProcedureIR, to: ProcedureIR): SemanticDiffResult {
  if (from.procedure.key !== to.procedure.key) {
    return { ok: false, code: 'VALIDATION_FAILED', reason: 'KEY_MISMATCH' };
  }
  if (major(from.irVersion) !== major(to.irVersion)) {
    return { ok: false, code: 'VALIDATION_FAILED', reason: 'IR_MAJOR_MISMATCH' };
  }
  const out = new Collector();
  let nodeMapping: NodeMapping[];
  if (from.hashes.irHash === to.hashes.irHash) {
    nodeMapping = from.nodes.map((node) => ({ from: node.id, to: node.id, class: 'UNCHANGED' }));
  } else {
    for (const section of SECTIONS) compareSection(section, from, to, out);
    compareRules(from, to, out);
    compareEdges(from, to, out);
    compareDependencies(from, to, out);
    nodeMapping = mapNodes(from, to, out);
  }
  const changes: DiffChange[] = out.changes
    .map((change) => ({
      id: sha256Of(
        `${change.class}|${change.subject.kind}|${change.subject.id}|${change.path}`,
      ).slice(7, 23),
      ...change,
      provenance: { from: anchorsOf(from, change.subject), to: anchorsOf(to, change.subject) },
    }))
    .sort(
      (x, y) =>
        Number(y.material) - Number(x.material) ||
        byKey(x.class, y.class) ||
        byKey(x.subject.id, y.subject.id) ||
        byKey(x.path, y.path) ||
        byKey(x.subject.kind, y.subject.kind),
    );
  const counts = Object.fromEntries(CANONICAL_ENUMS.DiffClass.map((cls) => [cls, 0])) as Record<
    DiffClass,
    number
  >;
  for (const change of changes) counts[change.class] += 1;
  return {
    ok: true,
    diff: {
      from: sideOf(from),
      to: sideOf(to),
      identical: changes.every((change) => change.class === 'DISPLAY_ONLY'),
      material: changes.some((change) => change.material),
      changes,
      nodeMapping,
      counts,
    },
  };
}
