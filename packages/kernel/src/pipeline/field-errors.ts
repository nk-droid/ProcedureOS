import { MAX_FIELD_ERRORS, fieldErrorMessage } from '@procedureos/contracts';
import type { FieldError, FieldErrorCode } from '@procedureos/contracts';
import type { z } from 'zod';

/**
 * Maps Zod issues to S02-DR-014 field errors: paths in dot/bracket notation from the envelope
 * root, standard codes only, default texts only, at most 50. Submitted values are never echoed;
 * `root` (the value that was parsed) is read only to tell a missing field (`REQUIRED`) from a wrong
 * one (`INVALID_TYPE`). `prefix` is the parsed value's path from the envelope root, e.g.
 * `['payload']` when a command schema parsed the payload alone.
 */
export function fieldErrorsFromZod(
  issues: readonly z.core.$ZodIssue[],
  root: unknown,
  prefix: readonly PropertyKey[] = [],
): FieldError[] {
  const out: FieldError[] = [];
  for (const issue of issues) {
    if (out.length >= MAX_FIELD_ERRORS) break;
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.push(fieldError([...prefix, ...issue.path, key], 'UNRECOGNIZED_KEY'));
      }
    } else {
      out.push(fieldError([...prefix, ...issue.path], codeFor(issue, root)));
    }
  }
  return out.slice(0, MAX_FIELD_ERRORS);
}

export function fieldError(path: readonly PropertyKey[], code: FieldErrorCode): FieldError {
  return { path: formatPath(path), code, message: fieldErrorMessage(code) };
}

/** `['payload', 'items', 2, 'name']` → `payload.items[2].name`. */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') out += `[${String(segment)}]`;
    else out += out === '' ? String(segment) : `.${String(segment)}`;
  }
  return out;
}

function codeFor(issue: z.core.$ZodIssue, root: unknown): FieldErrorCode {
  // Zod reports a missing field as whatever its schema expected (e.g. `invalid_value` for enums).
  if (!hasPath(root, issue.path)) return 'REQUIRED';
  switch (issue.code) {
    case 'invalid_type':
      return 'INVALID_TYPE';
    case 'too_small':
      return 'TOO_SMALL';
    case 'too_big':
      return 'TOO_BIG';
    case 'invalid_value':
      return 'INVALID_ENUM';
    case 'unrecognized_keys':
      return 'UNRECOGNIZED_KEY';
    case 'invalid_format':
    case 'invalid_union':
    case 'invalid_key':
    case 'invalid_element':
    case 'not_multiple_of':
    case 'custom':
      return 'INVALID_FORMAT';
  }
}

/** An `undefined` value counts as missing: internal callers can build such objects, JSON cannot. */
function hasPath(root: unknown, path: readonly PropertyKey[]): boolean {
  let node = root;
  for (const segment of path) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, segment)) return false;
    node = (node as Record<PropertyKey, unknown>)[segment];
  }
  return node !== undefined;
}
