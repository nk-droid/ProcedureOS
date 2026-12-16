import { evaluate } from '../../src/expr/evaluate.js';
import { toTypedValue } from '../../src/expr/json-codec.js';
import { scopeOf, type TypeScope } from '../../src/expr/scope.js';
import { compileExpression, type ExprPosition } from '../../src/expr/typecheck.js';
import {
  arrayOf,
  BOOLEAN,
  DATETIME,
  DECIMAL,
  DURATION,
  enumOf,
  INTEGER,
  objectOf,
  STRING,
  withNullable,
} from '../../src/expr/types.js';
import type { EvalResult, TypedValue } from '../../src/expr/values.js';

/** A small scope covering every kind; `qualityContext` is a context fact (S06-AC-007). */
export const SCOPE = scopeOf({
  inputs: {
    kind: 'inputs',
    type: objectOf({
      amount: DECIMAL,
      count: INTEGER,
      maybeCount: withNullable(INTEGER, true),
      name: STRING,
      maybeName: withNullable(STRING, true),
      tags: arrayOf(STRING),
      amounts: arrayOf(DECIMAL),
      counts: arrayOf(INTEGER),
      others: arrayOf(INTEGER),
      maybeTags: arrayOf(withNullable(STRING, true)),
      kind: enumOf(['A', 'B']),
      when: DATETIME,
      wait: DURATION,
      flag: BOOLEAN,
      maybeFlag: withNullable(BOOLEAN, true),
    }),
  },
  qualityContext: {
    kind: 'fact',
    type: objectOf({
      scopeResolved: withNullable(BOOLEAN, true),
      sourceFindingIds: withNullable(arrayOf(STRING), true),
      state: enumOf(['known', 'unknown', 'stale', 'conflict']),
    }),
  },
  evaluationTime: { kind: 'evaluationTime', type: DATETIME },
});

export const NOW = '2026-06-01T12:00:00.000Z';

/** Values for the non-nullable fields of {@link SCOPE}; tests override what they need. */
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  inputs: {
    amount: '0',
    count: 0,
    name: '',
    tags: [],
    amounts: [],
    counts: [],
    others: [],
    maybeTags: [],
    kind: 'A',
    when: NOW,
    wait: 'PT0S',
    flag: false,
  },
  qualityContext: { state: 'known' },
};

/** Typed bindings for every root of `scope` from plain JSON (missing roots become `{}`). */
export function bind(json: Readonly<Record<string, unknown>>, scope: TypeScope = SCOPE) {
  const bindings = new Map<string, TypedValue>();
  for (const [name, root] of scope.roots) {
    if (root.kind === 'evaluationTime') continue;
    const given = Object.hasOwn(json, name) ? json[name] : {};
    const defaults = DEFAULTS[name];
    const merged =
      defaults !== undefined && typeof given === 'object' && given !== null
        ? { ...defaults, ...given }
        : given;
    const value = toTypedValue(root.type, merged);
    if ('error' in value) throw new Error(`binding ${name} does not match its type`);
    bindings.set(name, value);
  }
  return bindings;
}

/** Compiles `src` (no ERROR diagnostics allowed) and evaluates it. */
export function run(
  src: string,
  json: Readonly<Record<string, unknown>> = {},
  options: { scope?: TypeScope; position?: ExprPosition } = {},
): EvalResult {
  const scope = options.scope ?? SCOPE;
  const compiled = compileExpression(src, scope, options.position ?? 'VALUE');
  if (compiled.expr === undefined) {
    throw new Error(`${src}: ${compiled.diagnostics.map((d) => d.code).join(', ')}`);
  }
  return evaluate(compiled.expr, bind(json, scope), { evaluationTime: NOW });
}
