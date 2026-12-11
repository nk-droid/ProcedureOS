import { quoteTable } from '../db/identifiers.js';
import { KernelInvariantError } from '../errors/invariant.js';
import type { CursorValue } from './cursor.js';
import type { KeysetPage } from './define-query.js';

export type KeysetSql = {
  /** Row-value comparison after the previous page; `null` on the first page. */
  readonly where: string | null;
  readonly orderBy: string;
  /** Parameters for `where`, numbered from `firstParam`. */
  readonly params: readonly CursorValue[];
};

/**
 * Keyset SQL for a LIST page (S02-DR-035, design §5.6): `(a, b, id) > ($n, …)` and
 * `ORDER BY a, b, id` (`<` and `DESC` for descending sorts). `columns` are the sort keys' columns
 * then the id column, optionally qualified (`p.title`); they must be NOT NULL, or rows drop out of
 * the comparison. Append `LIMIT page.fetch`.
 */
export function keysetSql(page: KeysetPage, columns: readonly string[], firstParam = 1): KeysetSql {
  if (columns.length !== page.sort.keys.length + 1) {
    throw new KernelInvariantError(
      'query.keyset_columns',
      `keyset needs ${String(page.sort.keys.length + 1)} columns, got ${String(columns.length)}`,
    );
  }
  const quoted = columns.map(quoteTable);
  const descending = page.sort.direction === 'desc';
  const orderBy = quoted.map((c) => `${c} ${descending ? 'DESC' : 'ASC'}`).join(', ');
  if (page.after === null) return { where: null, orderBy, params: [] };
  if (page.after.length !== columns.length) {
    throw new KernelInvariantError('query.keyset_cursor', 'cursor key does not match the sort');
  }
  const placeholders = page.after.map((_, i) => `$${String(firstParam + i)}`).join(', ');
  return {
    where: `(${quoted.join(', ')}) ${descending ? '<' : '>'} (${placeholders})`,
    orderBy,
    params: page.after,
  };
}
