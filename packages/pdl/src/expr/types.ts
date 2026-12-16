/** Expression types (design §4.5, IR `IRType`; `any` marks an unresolved reference). */

export type ExprKind =
  | 'string'
  | 'boolean'
  | 'tribool'
  | 'integer'
  | 'decimal'
  | 'datetime'
  | 'duration'
  | 'enum'
  | 'array'
  | 'object'
  | 'any';

export type ExprType = {
  readonly kind: ExprKind;
  readonly nullable: boolean;
  readonly values?: readonly string[];
  readonly of?: ExprType;
  readonly fields?: Readonly<Record<string, ExprType>>;
  readonly schemaRef?: string;
};

export function scalar(kind: ExprKind, nullable = false): ExprType {
  return { kind, nullable };
}

export const ANY: ExprType = { kind: 'any', nullable: true };
export const BOOLEAN = scalar('boolean');
export const TRIBOOL = scalar('tribool');
export const INTEGER = scalar('integer');
export const DECIMAL = scalar('decimal');
export const STRING = scalar('string');
export const DATETIME = scalar('datetime');
export const DURATION = scalar('duration');

export function arrayOf(of: ExprType, nullable = false): ExprType {
  return { kind: 'array', nullable, of };
}

export function objectOf(fields: Record<string, ExprType>, nullable = false): ExprType {
  const map: Record<string, ExprType> = Object.create(null) as Record<string, ExprType>;
  for (const [name, type] of Object.entries(fields)) map[name] = type;
  return { kind: 'object', nullable, fields: map };
}

export function enumOf(values: readonly string[], nullable = false): ExprType {
  return { kind: 'enum', nullable, values: [...values] };
}

export function withNullable(type: ExprType, nullable: boolean): ExprType {
  return type.nullable === nullable ? type : { ...type, nullable };
}

export function isNumeric(type: ExprType): boolean {
  return type.kind === 'integer' || type.kind === 'decimal';
}

/** `boolean` or `tribool` (a nullable boolean is a tribool). */
export function isLogical(type: ExprType): boolean {
  return type.kind === 'boolean' || type.kind === 'tribool' || type.kind === 'any';
}

/** Whether a logical value can be UNKNOWN. */
export function isTri(type: ExprType): boolean {
  return type.kind === 'tribool' || (type.kind === 'boolean' && type.nullable);
}

/** Human-readable type, e.g. `decimal?` or `array<string>`. */
export function displayType(type: ExprType): string {
  const suffix = type.nullable && type.kind !== 'tribool' && type.kind !== 'any' ? '?' : '';
  if (type.kind === 'array') return `array<${displayType(type.of ?? ANY)}>${suffix}`;
  if (type.kind === 'enum') return `enum(${(type.values ?? []).join('|')})${suffix}`;
  return `${type.kind}${suffix}`;
}

/** Assignability (design §4.5): tribool is never assignable to boolean. */
export function isAssignable(from: ExprType, to: ExprType): boolean {
  if (from.kind === 'any' || to.kind === 'any') return true;
  if (from.nullable && !to.nullable) return false;
  if (from.kind === 'tribool') return to.kind === 'tribool';
  if (to.kind === 'tribool') return from.kind === 'boolean';
  if (from.kind === to.kind) {
    if (from.kind === 'enum')
      return (from.values ?? []).every((v) => (to.values ?? []).includes(v));
    if (from.kind === 'array') return isAssignable(from.of ?? ANY, to.of ?? ANY);
    return true;
  }
  if (from.kind === 'integer' && to.kind === 'decimal') return true;
  return from.kind === 'enum' && to.kind === 'string';
}
