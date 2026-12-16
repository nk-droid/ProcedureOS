import {
  evaluate,
  guardMatches,
  printExpression,
  TRIBOOL,
  type ExprNode,
  type ExprType,
  type IRExpr,
  type PathSegment,
  type TypedValue,
  type TypeScope,
} from '@procedureos/pdl';

/**
 * Bounded valuation domains (design §5.3.4, DD-06). Guard leaves over enumerable atoms (booleans,
 * enums, strings and numbers compared with literals) keep their meaning; any other leaf becomes
 * an opaque TRUE/FALSE/UNKNOWN predicate. Up to 4,096 valuations are enumerated; larger spaces are
 * sampled with xoshiro128** seeded by the source hash, which makes the analysis inconclusive.
 */

export const MAX_VALUATIONS = 4_096;
const NOW = '2000-01-01T00:00:00.000Z';

export type Atom = {
  readonly key: string;
  readonly root: string;
  readonly segs: readonly string[];
  readonly opaque: boolean;
  readonly domain: readonly TypedValue[];
};

export type GuardSet = {
  readonly atoms: readonly Atom[];
  /** Guards with opaque leaves replaced by `$<n>` atom roots. */
  readonly guards: readonly ExprNode[];
  readonly opaque: boolean;
};

export type Valuation = readonly TypedValue[];

type Path = Extract<ExprNode, { k: 'path' }>;
type AtomDraft = { root: string; segs: string[]; type: ExprType; literals: TypedValue[] };

const NULL: TypedValue = { t: 'null' };
const TRUE: TypedValue = { t: 'boolean', v: true };
const FALSE: TypedValue = { t: 'boolean', v: false };
const ENUMERABLE = new Set([
  'boolean',
  'tribool',
  'enum',
  'string',
  'integer',
  'decimal',
  'datetime',
  'duration',
]);
const CONSTRUCTORS = new Set(['decimal', 'datetime', 'duration']);

function constant(node: ExprNode): TypedValue | null {
  const literal =
    node.k === 'lit' ||
    (node.k === 'neg' && node.e.k === 'lit' && node.e.t !== 'string' && node.e.t !== 'boolean') ||
    (node.k === 'call' && CONSTRUCTORS.has(node.fn) && node.args[0]?.k === 'lit');
  if (!literal) return null;
  const result = evaluate({ ast: node }, new Map(), { evaluationTime: NOW });
  return result.ok ? result.value : null;
}

function pathType(scope: TypeScope, path: Path, lambdas: ReadonlySet<string>): ExprType | null {
  if (lambdas.has(path.root)) return null;
  let type = scope.roots.get(path.root)?.type;
  let nullable = type?.nullable ?? false;
  for (const seg of path.segs) {
    if (type === undefined || typeof seg === 'number' || type.kind !== 'object') return null;
    type = type.fields?.[seg];
    nullable ||= type?.nullable ?? false;
  }
  return type === undefined || type.kind === 'any' ? null : { ...type, nullable };
}

class Abstraction {
  readonly drafts = new Map<string, AtomDraft>();
  readonly opaqueKeys: string[] = [];

  constructor(readonly scope: TypeScope) {}

  atom(path: Path, literal?: TypedValue): boolean {
    const type = pathType(this.scope, path, new Set());
    if (type === null) return false;
    const scalar = ENUMERABLE.has(type.kind);
    if (!scalar && literal !== undefined) return false;
    const key = printExpression(path);
    const draft = this.drafts.get(key) ?? {
      root: path.root,
      segs: path.segs.map(String),
      type,
      literals: [],
    };
    if (literal !== undefined) draft.literals.push(literal);
    this.drafts.set(key, draft);
    return true;
  }

  #scalarPath(node: ExprNode): node is Path {
    if (node.k !== 'path' || node.segs.some((seg: PathSegment) => typeof seg === 'number'))
      return false;
    const type = pathType(this.scope, node, new Set());
    return type !== null && ENUMERABLE.has(type.kind);
  }

  /** Registers the atoms of an enumerable leaf; false when the leaf must be opaque. */
  #leaf(node: ExprNode): boolean {
    if (node.k === 'lit') return node.t === 'boolean';
    if (node.k === 'path') {
      const type = this.#scalarPath(node) ? pathType(this.scope, node, new Set()) : null;
      return (type?.kind === 'boolean' || type?.kind === 'tribool') && this.atom(node);
    }
    if (node.k === 'isnull' || (node.k === 'call' && node.fn === 'present')) {
      const target = node.k === 'isnull' ? node.e : node.args[0];
      return (
        target?.k === 'path' &&
        !target.segs.some((seg) => typeof seg === 'number') &&
        this.atom(target)
      );
    }
    if (node.k === 'cmp') {
      const [path, other] = this.#scalarPath(node.l) ? [node.l, node.r] : [node.r, node.l];
      if (!this.#scalarPath(path)) return false;
      const value = constant(other);
      if (value !== null) return this.atom(path, value);
      const type = pathType(this.scope, path, new Set());
      const finite = (candidate: ExprNode) => {
        const kind = this.#scalarPath(candidate)
          ? pathType(this.scope, candidate, new Set())?.kind
          : undefined;
        return kind === 'boolean' || kind === 'tribool' || kind === 'enum';
      };
      return (
        finite(path) &&
        finite(other) &&
        type !== null &&
        this.atom(path) &&
        this.atom(other as Path)
      );
    }
    if (node.k === 'in') {
      if (!this.#scalarPath(node.l) || node.r.k !== 'list') return false;
      const values = node.r.items.map(constant);
      if (values.some((value) => value === null)) return false;
      const path = node.l;
      return values.every((value) => value !== null && this.atom(path, value));
    }
    return false;
  }

  abstract(node: ExprNode): ExprNode {
    if (node.k === 'and' || node.k === 'or')
      return { k: node.k, es: node.es.map((e) => this.abstract(e)) };
    if (node.k === 'not') return { k: 'not', e: this.abstract(node.e) };
    if (this.#leaf(node)) return node;
    const key = printExpression(node);
    let index = this.opaqueKeys.indexOf(key);
    if (index === -1) index = this.opaqueKeys.push(key) - 1;
    return { k: 'path', root: `$${String(index)}`, segs: [] };
  }
}

type Scalar = Extract<TypedValue, { t: 'integer' | 'decimal' | 'datetime' | 'duration' }>;

function isScalar(value: TypedValue): value is Scalar {
  return (
    value.t === 'integer' ||
    value.t === 'decimal' ||
    value.t === 'datetime' ||
    value.t === 'duration'
  );
}

function shifted(value: Scalar, decimals: number): TypedValue[] {
  const literal = (v: Scalar): ExprNode =>
    v.t === 'integer'
      ? { k: 'lit', t: 'integer', v: String(Math.abs(v.v)) }
      : { k: 'call', fn: v.t, args: [{ k: 'lit', t: 'string', v: v.v }] };
  const base: ExprNode =
    value.t === 'integer' && value.v < 0 ? { k: 'neg', e: literal(value) } : literal(value);
  const delta: ExprNode =
    value.t === 'integer'
      ? { k: 'lit', t: 'integer', v: '1' }
      : value.t === 'decimal'
        ? { k: 'lit', t: 'decimal', v: `0.${'0'.repeat(decimals)}1` }
        : { k: 'call', fn: 'duration', args: [{ k: 'lit', t: 'string', v: 'PT0.001S' }] };
  const out: TypedValue[] = [];
  for (const op of ['-', '+'] as const) {
    const result = evaluate({ ast: { k: 'arith', op, l: base, r: delta } }, new Map(), {
      evaluationTime: NOW,
    });
    if (result.ok) out.push(result.value);
  }
  return out;
}

function domainOf(draft: AtomDraft): TypedValue[] {
  const { type } = draft;
  const values: TypedValue[] = [];
  if (type.kind === 'boolean' || type.kind === 'tribool') values.push(TRUE, FALSE);
  else if (type.kind === 'enum')
    values.push(...(type.values ?? []).map((v): TypedValue => ({ t: 'enum', v })));
  else if (type.kind === 'string') {
    const literals = draft.literals.flatMap((v) =>
      v.t === 'string' || v.t === 'enum' ? [v.v] : [],
    );
    let fresh = '~';
    while (literals.includes(fresh)) fresh += '~';
    values.push(...literals.map((v): TypedValue => ({ t: 'string', v })), {
      t: 'string',
      v: fresh,
    });
  } else if (ENUMERABLE.has(type.kind)) {
    const literals = draft.literals.filter(
      (v) => v.t === type.kind || (type.kind === 'decimal' && v.t === 'integer'),
    );
    const decimals = Math.max(
      0,
      ...literals.map((v) => (v.t === 'decimal' ? (v.v.split('.')[1]?.length ?? 0) : 0)),
    );
    for (const literal of literals) {
      const value: TypedValue =
        type.kind === 'decimal' && literal.t === 'integer'
          ? { t: 'decimal', v: String(literal.v) }
          : literal;
      values.push(value, ...(isScalar(value) ? shifted(value, decimals) : []));
    }
    if (values.length === 0) values.push(type.kind === 'integer' ? { t: 'integer', v: 0 } : NULL);
  } else {
    values.push(
      type.kind === 'array'
        ? { t: 'array', v: [] }
        : { t: 'object', v: Object.create(null) as Record<string, TypedValue> },
    );
  }
  if (type.nullable || type.kind === 'tribool') values.push(NULL);
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = JSON.stringify(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Abstracts `guards` over their atoms; `extraPaths` adds atoms such as fact `state`. */
export function guardSet(
  guards: readonly IRExpr[],
  scope: TypeScope,
  extraPaths: readonly string[] = [],
): GuardSet {
  const abstraction = new Abstraction(scope);
  const abstracted = guards.map((guard) => abstraction.abstract(guard.ast));
  for (const extra of extraPaths) {
    const [root = '', ...segs] = extra.split('.');
    const path: Path = { k: 'path', root, segs };
    abstraction.atom(path);
  }
  const atoms: Atom[] = [...abstraction.drafts.entries()].map(([key, draft]) => ({
    key,
    root: draft.root,
    segs: draft.segs,
    opaque: false,
    domain: domainOf(draft),
  }));
  abstraction.opaqueKeys.forEach((key, index) => {
    atoms.push({
      key,
      root: `$${String(index)}`,
      segs: [],
      opaque: true,
      domain: [TRUE, FALSE, NULL],
    });
  });
  atoms.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { atoms, guards: abstracted, opaque: abstraction.opaqueKeys.length > 0 };
}

/** xoshiro128** (Blackman & Vigna), seeded from a `sha256:` hash. */
export function xoshiro128(seedHash: string): () => number {
  const hex = seedHash.replace(/^sha256:/, '').padEnd(32, '0');
  const state: number[] = [0, 8, 16, 24].map(
    (offset) => Number.parseInt(hex.slice(offset, offset + 8), 16) >>> 0,
  );
  if (!state.some((word) => word !== 0)) state[0] = 1;
  const rotl = (x: number, k: number) => ((x << k) | (x >>> (32 - k))) >>> 0;
  return () => {
    const [s0 = 0, s1 = 0, s2 = 0, s3 = 0] = state;
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    const n2 = (s2 ^ s0) >>> 0;
    const n3 = (s3 ^ s1) >>> 0;
    state[1] = (s1 ^ n2) >>> 0;
    state[0] = (s0 ^ n3) >>> 0;
    state[2] = (n2 ^ t) >>> 0;
    state[3] = rotl(n3, 11);
    return result;
  };
}

/** Every valuation when the space is small enough, else a deterministic sample. */
export function valuations(
  set: GuardSet,
  seedHash: string,
): { exhaustive: boolean; list: Valuation[] } {
  const sizes = set.atoms.map((atom) => atom.domain.length);
  const total = sizes.reduce((product, size) => product * size, 1);
  const pick = (digits: readonly number[]): Valuation =>
    set.atoms.map((atom, i) => atom.domain[digits[i] ?? 0] ?? NULL);
  if (total <= MAX_VALUATIONS) {
    const list: Valuation[] = [];
    for (let n = 0; n < total; n += 1) {
      const digits: number[] = [];
      let rest = n;
      for (let i = sizes.length - 1; i >= 0; i -= 1) {
        const size = sizes[i] ?? 1;
        digits[i] = rest % size;
        rest = Math.floor(rest / size);
      }
      list.push(pick(digits));
    }
    return { exhaustive: true, list };
  }
  const next = xoshiro128(seedHash);
  const list = Array.from({ length: MAX_VALUATIONS }, () =>
    pick(sizes.map((size) => next() % size)),
  );
  return { exhaustive: false, list };
}

type Tree = { value?: TypedValue; children: Map<string, Tree> };

function toValue(tree: Tree): TypedValue {
  if (tree.value !== undefined && tree.children.size === 0) return tree.value;
  if (tree.value?.t === 'null') return NULL;
  const fields = Object.create(null) as Record<string, TypedValue>;
  for (const [name, child] of tree.children) fields[name] = toValue(child);
  return { t: 'object', v: fields };
}

/** Evaluates guard `index` under a valuation: TRUE, FALSE or UNKNOWN (errors count as UNKNOWN). */
export function evaluator(set: GuardSet) {
  return (valuation: Valuation) => {
    const roots = new Map<string, Tree>();
    let evaluationTime = NOW;
    set.atoms.forEach((atom, i) => {
      const value = valuation[i] ?? NULL;
      if (atom.root === 'evaluationTime' && atom.segs.length === 0) {
        if (value.t === 'datetime') evaluationTime = value.v;
        return;
      }
      let tree: Tree | undefined = roots.get(atom.root);
      if (tree === undefined) {
        tree = { children: new Map() };
        roots.set(atom.root, tree);
      }
      for (const seg of atom.segs) {
        let child: Tree | undefined = tree.children.get(seg);
        if (child === undefined) {
          child = { children: new Map() };
          tree.children.set(seg, child);
        }
        tree = child;
      }
      tree.value = value;
    });
    const bindings = new Map([...roots].map(([root, tree]) => [root, toValue(tree)]));
    return (index: number): 'TRUE' | 'FALSE' | 'UNKNOWN' => {
      const guard = set.guards[index];
      if (guard === undefined) return 'UNKNOWN';
      const result = evaluate({ ast: guard, type: TRIBOOL }, bindings, { evaluationTime });
      if (guardMatches(result)) return 'TRUE';
      return result.ok && result.tri === 'FALSE' ? 'FALSE' : 'UNKNOWN';
    };
  };
}

function show(value: TypedValue): string {
  if (value.t === 'null') return 'null';
  if (value.t === 'string' || value.t === 'enum') return `'${value.v}'`;
  if (value.t === 'object' || value.t === 'array') return 'present';
  return String(value.v);
}

/** A readable counter-example, e.g. `qualityContext.state = 'stale', qualityContext.scopeResolved = null`. */
export function describeValuation(set: GuardSet, valuation: Valuation): string {
  return set.atoms
    .map((atom, i) => {
      const value = valuation[i] ?? NULL;
      if (!atom.opaque) return `${atom.key} = ${show(value)}`;
      const truth = value.t === 'boolean' ? (value.v ? 'TRUE' : 'FALSE') : 'UNKNOWN';
      return `(${atom.key}) is ${truth}`;
    })
    .join(', ');
}
