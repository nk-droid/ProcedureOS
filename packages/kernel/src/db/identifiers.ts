import { KernelInvariantError } from '../errors/invariant.js';

/**
 * SQL identifiers built by the kernel come from registrations, never from requests (S02 design
 * §9 "SQL injection"). They are still validated and quoted: lowercase snake_case only.
 */
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** `"name"` for a validated column or schema name. */
export function quoteIdent(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new KernelInvariantError('db.invalid_identifier', `invalid SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

/** `"schema"."table"` or `"table"` for `schema.table` or `table`. */
export function quoteTable(name: string): string {
  const parts = name.split('.');
  if (parts.length > 2) {
    throw new KernelInvariantError('db.invalid_identifier', `invalid table name: ${name}`);
  }
  return parts.map(quoteIdent).join('.');
}
