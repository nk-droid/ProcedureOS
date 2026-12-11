import { MAX_PAGE_LIMIT } from '@procedureos/contracts';
import type { AggregateLock, Clock, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import { quoteIdent, quoteTable } from './identifiers.js';
import { isLocked, markLocked, txClient, txTenant } from './tx.js';

/** A tenant table owned by one module (S02-DR-053/054). */
export type TenantRepositorySpec<Row> = {
  /** Lock-set name for rows of this table, `^[a-z][a-z0-9_]{1,63}$`. */
  readonly aggregate: string;
  /** `table` or `schema.table`; must carry `tenant_id`. */
  readonly table: string;
  /** Columns the repository reads and writes, besides `tenant_id`. */
  readonly columns: readonly (keyof Row & string)[];
  readonly idColumn?: keyof Row & string;
  readonly revisionColumn?: keyof Row & string;
  /** Set from the clock on insert and update; `null` when the table has none. */
  readonly updatedAtColumn?: (keyof Row & string) | null;
};

export type KeysetPageRequest = {
  /** Sort columns; the ID column is appended as the tiebreaker. */
  readonly sortKeys?: readonly string[];
  readonly direction?: 'asc' | 'desc';
  /** `nextKey` of the previous page. */
  readonly after?: readonly unknown[];
  readonly limit: number;
};

export type KeysetPage<Row> = {
  readonly rows: Row[];
  /** Sort-key values of the last row when another page exists, else `null`. */
  readonly nextKey: unknown[] | null;
};

type Values = Record<string, unknown>;

/** The page size cap plus the row a query fetches to detect a next page. */
const MAX_REPOSITORY_LIMIT = MAX_PAGE_LIMIT + 1;

/**
 * Defense-in-depth base for module repositories (S02-DR-054): every statement repeats the
 * `tenant_id` predicate that RLS enforces, `tenant_id` is set from the transaction on insert, and
 * updates require the row to have been locked in the same transaction (S02-DR-021, E-06).
 */
export class TenantRepository<Row extends Values> {
  readonly aggregate: string;
  readonly #clock: Clock;
  readonly #table: string;
  readonly #columns: ReadonlySet<string>;
  readonly #id: string;
  readonly #revision: string;
  readonly #updatedAt: string | null;
  readonly #select: string;

  constructor(spec: TenantRepositorySpec<Row>, clock: Clock) {
    this.aggregate = spec.aggregate;
    this.#clock = clock;
    this.#table = quoteTable(spec.table);
    this.#id = spec.idColumn ?? 'id';
    this.#revision = spec.revisionColumn ?? 'revision';
    this.#updatedAt = spec.updatedAtColumn === undefined ? 'updated_at' : spec.updatedAtColumn;
    const columns = new Set<string>(spec.columns);
    if (columns.has('tenant_id')) {
      throw new KernelInvariantError(
        'repo.tenant_column_listed',
        'tenant_id is managed by the repository',
      );
    }
    for (const required of [this.#id, this.#revision, this.#updatedAt]) {
      if (required !== null && !columns.has(required)) {
        throw new KernelInvariantError('repo.missing_column', `columns must include ${required}`);
      }
    }
    this.#columns = columns;
    this.#select = ['tenant_id', ...columns].map(quoteIdent).join(', ');
  }

  /** The generic `(table, id, revision)` lock for this repository's aggregate. */
  get aggregateLock(): AggregateLock {
    return {
      aggregate: this.aggregate,
      lock: async (tx, id) => {
        const row = await this.lockById(tx, id);
        return row === null ? null : { revision: Number(row[this.#revision]) };
      },
    };
  }

  async findById(tx: Tx, id: string): Promise<Row | null> {
    return this.#one(tx, this.#byId(), id);
  }

  /** `SELECT … FOR UPDATE`; records the lock for {@link TenantRepository.updateWithRevision}. */
  async lockById(tx: Tx, id: string): Promise<Row | null> {
    const row = await this.#one(tx, `${this.#byId()} FOR UPDATE`, id);
    if (row !== null) markLocked(tx, this.aggregate, id);
    return row;
  }

  /** Inserts a row for the transaction's tenant; a caller-supplied `tenant_id` is rejected. */
  async insert(tx: Tx, values: Partial<Omit<Row, 'tenant_id'>>): Promise<Row> {
    const entries = this.#entries(values, 'insert');
    if (this.#updatedAt !== null && !entries.some(([column]) => column === this.#updatedAt)) {
      entries.push([this.#updatedAt, this.#clock.now()]);
    }
    const columns = ['tenant_id', ...entries.map(([column]) => column)].map(quoteIdent);
    const params = [txTenant(tx), ...entries.map(([, value]) => value)];
    const placeholders = params.map((_, i) => `$${String(i + 1)}`);
    const result = await txClient(tx).query<Row>(
      `INSERT INTO ${this.#table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) ` +
        `RETURNING ${this.#select}`,
      params,
    );
    const row = result.rows[0];
    if (row === undefined)
      throw new KernelInvariantError('repo.insert_no_row', 'INSERT returned no row');
    return row;
  }

  /**
   * Applies `patch` when the row is at revision `expected`, increments the revision and sets the
   * updated-at column from the clock. The row must have been locked in this transaction.
   */
  async updateWithRevision(
    tx: Tx,
    id: string,
    expected: number,
    patch: Partial<Omit<Row, 'tenant_id'>>,
  ): Promise<Row> {
    if (!isLocked(tx, this.aggregate, id)) {
      throw new KernelInvariantError(
        'repo.update_unlocked',
        `${this.aggregate} ${id} was updated without being locked in this transaction`,
      );
    }
    const entries = this.#entries(patch, 'update');
    const params: unknown[] = [txTenant(tx), id, expected];
    const sets = entries.map(([column, value]) => {
      params.push(value);
      return `${quoteIdent(column)} = $${String(params.length)}`;
    });
    sets.push(`${quoteIdent(this.#revision)} = ${quoteIdent(this.#revision)} + 1`);
    if (this.#updatedAt !== null) {
      params.push(this.#clock.now());
      sets.push(`${quoteIdent(this.#updatedAt)} = $${String(params.length)}`);
    }
    const result = await txClient(tx).query<Row>(
      `UPDATE ${this.#table} SET ${sets.join(', ')} ` +
        `WHERE "tenant_id" = $1 AND ${quoteIdent(this.#id)} = $2 AND ${quoteIdent(this.#revision)} = $3 ` +
        `RETURNING ${this.#select}`,
      params,
    );
    const updated = result.rows[0];
    if (updated !== undefined) return updated;
    const current = await this.findById(tx, id);
    if (current === null) throw new KernelError('NOT_FOUND', `${this.aggregate} ${id} not found`);
    throw new KernelError(
      'CONFLICT_STALE_REVISION',
      `${this.aggregate} ${id} is at revision ${String(current[this.#revision])}, expected ${String(expected)}`,
    );
  }

  /**
   * Keyset page: `WHERE (keys…, id) > after ORDER BY keys…, id LIMIT limit + 1`. Query handlers
   * pass `page.fetch` (a client limit plus one) and return `rows` as they are.
   */
  async pageByKeyset(tx: Tx, page: KeysetPageRequest): Promise<KeysetPage<Row>> {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > MAX_REPOSITORY_LIMIT) {
      throw new KernelInvariantError(
        'repo.page_limit',
        `limit must be 1 to ${String(MAX_REPOSITORY_LIMIT)}`,
      );
    }
    const keys = [...(page.sortKeys ?? []), this.#id];
    for (const key of keys) this.#known(key);
    const desc = page.direction === 'desc';
    const params: unknown[] = [txTenant(tx)];
    let where = '"tenant_id" = $1';
    if (page.after !== undefined) {
      if (page.after.length !== keys.length) {
        throw new KernelInvariantError(
          'repo.page_key',
          `after must have ${String(keys.length)} values`,
        );
      }
      const placeholders = page.after.map((value) => {
        params.push(value);
        return `$${String(params.length)}`;
      });
      where += ` AND (${keys.map(quoteIdent).join(', ')}) ${desc ? '<' : '>'} (${placeholders.join(', ')})`;
    }
    params.push(page.limit + 1);
    const order = keys.map((key) => `${quoteIdent(key)}${desc ? ' DESC' : ''}`).join(', ');
    const result = await txClient(tx).query<Row>(
      `SELECT ${this.#select} FROM ${this.#table} WHERE ${where} ORDER BY ${order} LIMIT $${String(params.length)}`,
      params,
    );
    const rows = result.rows.slice(0, page.limit);
    const last = rows.at(-1);
    const nextKey =
      result.rows.length > page.limit && last !== undefined ? keys.map((key) => last[key]) : null;
    return { rows, nextKey };
  }

  #byId(): string {
    return `SELECT ${this.#select} FROM ${this.#table} WHERE "tenant_id" = $1 AND ${quoteIdent(this.#id)} = $2`;
  }

  async #one(tx: Tx, sql: string, id: string): Promise<Row | null> {
    const result = await txClient(tx).query<Row>(sql, [txTenant(tx), id]);
    return result.rows[0] ?? null;
  }

  #known(column: string): void {
    if (!this.#columns.has(column)) {
      throw new KernelInvariantError(
        'repo.unknown_column',
        `${this.aggregate} has no column ${column}`,
      );
    }
  }

  #entries(values: Values, mode: 'insert' | 'update'): [string, unknown][] {
    const entries = Object.entries(values).filter(([, value]) => value !== undefined);
    for (const [column] of entries) {
      if (column === 'tenant_id') {
        throw new KernelInvariantError(
          'repo.tenant_id_supplied',
          'tenant_id comes from the transaction, not the caller',
        );
      }
      this.#known(column);
      const protectedColumns =
        mode === 'update' ? [this.#id, this.#revision, this.#updatedAt] : [this.#revision];
      if (protectedColumns.includes(column)) {
        throw new KernelInvariantError(
          'repo.protected_column',
          `${column} is set by the repository`,
        );
      }
    }
    return entries;
  }
}
