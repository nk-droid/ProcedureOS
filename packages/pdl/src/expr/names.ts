/** Builtin function names (design §4.4.5); calls to anything else are rejected. */
export const BUILTIN_FUNCTIONS = [
  'size',
  'contains',
  'startsWith',
  'endsWith',
  'lower',
  'upper',
  'trim',
  'present',
  'coalesce',
  'count',
  'any',
  'all',
  'none',
  'countIf',
  'sum',
  'min',
  'max',
  'abs',
  'floor',
  'ceil',
  'round',
  'decimal',
  'datetime',
  'duration',
  'daysBetween',
] as const;
export type BuiltinName = (typeof BUILTIN_FUNCTIONS)[number];

export const BUILTINS: ReadonlySet<string> = new Set(BUILTIN_FUNCTIONS);

/** Functions whose second argument is a lambda `x -> …`. */
export const LAMBDA_FUNCTIONS: ReadonlySet<string> = new Set(['any', 'all', 'none', 'countIf']);
