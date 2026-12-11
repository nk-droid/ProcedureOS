import type { Tx } from '@procedureos/contracts';
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import type { CompiledQuery, DatabaseConnection, Dialect, Driver, QueryResult } from 'kysely';
import { KernelInvariantError } from '../errors/invariant.js';
import { txClient } from './tx.js';

const MUTATING_COMMANDS: ReadonlySet<string> = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);

function transactionControl(): Promise<never> {
  return Promise.reject(
    new KernelInvariantError(
      'module_db.transaction_control',
      'module code runs inside a kernel transaction and cannot begin, commit or roll back',
    ),
  );
}

/** Runs Kysely queries on the connection of an open kernel transaction. */
class TxConnection implements DatabaseConnection {
  readonly #tx: Tx;

  constructor(tx: Tx) {
    this.#tx = tx;
  }

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    const { command, rowCount, rows } = await txClient(this.#tx).query(compiled.sql, [
      ...compiled.parameters,
    ]);
    return {
      ...(MUTATING_COMMANDS.has(command) ? { numAffectedRows: BigInt(rowCount ?? 0) } : {}),
      rows: rows as R[],
    };
  }

  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new KernelInvariantError(
      'module_db.stream',
      'streaming is not supported inside kernel transactions; page with keysets instead',
    );
  }
}

/** A driver bound to one transaction: no pool, and transaction control is refused. */
class TxDriver implements Driver {
  readonly #connection: TxConnection;

  constructor(tx: Tx) {
    this.#connection = new TxConnection(tx);
  }

  init(): Promise<void> {
    return Promise.resolve();
  }

  acquireConnection(): Promise<DatabaseConnection> {
    return Promise.resolve(this.#connection);
  }

  beginTransaction(): Promise<void> {
    return transactionControl();
  }

  commitTransaction(): Promise<void> {
    return transactionControl();
  }

  rollbackTransaction(): Promise<void> {
    return transactionControl();
  }

  releaseConnection(): Promise<void> {
    return Promise.resolve();
  }

  destroy(): Promise<void> {
    return Promise.resolve();
  }
}

const cache = new WeakMap<Tx, Kysely<unknown>>();

/**
 * Typed query builder for a module's own tables inside a kernel transaction (S02 design §4.2,
 * ADR "Kysely with module-owned table types"). Statements run on the transaction's connection, so
 * RLS and the transaction's tenant, timeouts and read-only mode all apply.
 */
export function moduleDb<Tables>(tx: Tx): Kysely<Tables> {
  txClient(tx); // fail fast on unknown or finished transactions
  let db = cache.get(tx);
  if (db === undefined) {
    const dialect: Dialect = {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new TxDriver(tx),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    };
    db = new Kysely<unknown>({ dialect });
    cache.set(tx, db);
  }
  return db as Kysely<Tables>;
}
