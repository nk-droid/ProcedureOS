import { isPermissionKey } from '@procedureos/contracts';
import type { AuthzFacts, PermissionKey, ResourceRef } from '@procedureos/contracts';
import { z } from 'zod';
import { CLIENT_IDENTITY_FIELDS } from './identity-fields.js';
import type { ClientIdentityField } from './identity-fields.js';

/**
 * Checks shared by `defineCommand` and `defineQuery` (S02-DR-028). Each takes `fail`, which
 * builds the caller's definition error for a problem.
 */
export type DefinitionFailure = (problem: string) => Error;

/** No permission check beyond a verified caller; registries accept it for kernel diagnostics only. */
export const AUTHENTICATED_ONLY = Object.freeze({ authorization: 'AUTHENTICATED_ONLY' } as const);
export type AuthenticatedOnly = typeof AUTHENTICATED_ONLY;

export type CommandPermission = PermissionKey | AuthenticatedOnly;

/** The target of an operation, resolved at S8 for authorization (S02-DR-018). */
export type ResolvedResource = { readonly ref: ResourceRef; readonly facts?: AuthzFacts };

/** Payloads and params are strict objects: unknown keys fail with `UNRECOGNIZED_KEY` (S02-DR-013). */
export type StrictPayload = z.ZodObject<z.core.$ZodLooseShape, z.core.$strict>;

export function isAuthenticatedOnly(
  permission: CommandPermission,
): permission is AuthenticatedOnly {
  return typeof permission === 'object';
}

export function isStrictObject(schema: unknown): boolean {
  return schema instanceof z.ZodObject && schema.def.catchall?._zod.def.type === 'never';
}

export function uniqueSubset<T extends string>(
  fail: DefinitionFailure,
  field: string,
  values: readonly T[],
  allowed: readonly string[],
): readonly T[] {
  if (values.length === 0) throw fail(`${field} must not be empty`);
  if (new Set(values).size !== values.length) throw fail(`${field} has duplicates`);
  const unknown = values.filter((v) => !allowed.includes(v));
  if (unknown.length > 0) throw fail(`${field} has unknown values ${unknown.join(', ')}`);
  return Object.freeze([...values]);
}

export function checkInteger(
  fail: DefinitionFailure,
  field: string,
  value: number,
  min: number,
  max: number,
): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw fail(`${field} must be an integer from ${String(min)} to ${String(max)}`);
  }
}

export function checkPermission(fail: DefinitionFailure, permission: unknown): CommandPermission {
  if (typeof permission === 'string' && isPermissionKey(permission)) return permission;
  if (
    typeof permission === 'object' &&
    permission !== null &&
    Object.keys(permission).length === 1 &&
    (permission as { authorization?: unknown }).authorization === 'AUTHENTICATED_ONLY'
  ) {
    return AUTHENTICATED_ONLY;
  }
  throw fail('permission must be a catalog permission key or AUTHENTICATED_ONLY');
}

export function checkReadPermission(
  fail: DefinitionFailure,
  readPermission: unknown,
): PermissionKey | undefined {
  if (readPermission === undefined) return undefined;
  if (typeof readPermission === 'string' && isPermissionKey(readPermission)) return readPermission;
  throw fail('readPermission must be a catalog permission key');
}

const IDENTITY_FIELDS = new Set<string>(CLIENT_IDENTITY_FIELDS);

/** Identity fields a schema may keep (S02-DR-015): known fields declared in the shape. */
export function checkIdentityAllowList(
  fail: DefinitionFailure,
  allowList: readonly ClientIdentityField[],
  schema: StrictPayload,
  schemaName: string,
): readonly ClientIdentityField[] {
  for (const field of allowList) {
    if (!IDENTITY_FIELDS.has(field))
      throw fail(`identityFieldAllowList has unknown field ${field}`);
    if (!Object.hasOwn(schema.shape, field)) {
      throw fail(`identityFieldAllowList field ${field} is not in ${schemaName}`);
    }
  }
  return Object.freeze([...allowList]);
}
