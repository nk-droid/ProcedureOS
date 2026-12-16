import { formatInstant } from '@procedureos/contracts';
import type {
  CctId,
  ContextVersionedRef,
  DataOrigin,
  FactSchemaOrigin,
  FscId,
  Instant,
  JsonValue,
  PrefixedId,
  Sha256,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type { ContextContractsTable, ContextTables, FactSchemasTable } from './schema.js';

/*
 * `fact_schemas` and `context_contracts` (migration 0018). Both are insert-only: an insert that
 * meets a unique key inserts nothing and returns null, and the caller reads what is stored. Every
 * statement names the tenant; RLS repeats the predicate (S02-DR-054). Bodies come back as stored,
 * unvalidated: the registry parses them.
 */

const db = (tx: Tx) => moduleDb<ContextTables>(tx);

export type StoredFactSchema = {
  readonly id: FscId;
  readonly ref: ContextVersionedRef;
  readonly body: unknown;
  readonly hash: Sha256;
  readonly origin: FactSchemaOrigin;
  readonly providedBy: ContextVersionedRef | null;
  readonly createdAt: Instant;
};

export type NewFactSchema = {
  readonly id: FscId;
  readonly ref: ContextVersionedRef;
  readonly key: string;
  readonly version: string;
  readonly body: JsonValue;
  readonly hash: Sha256;
  readonly origin: FactSchemaOrigin;
  readonly providedBy: ContextVersionedRef | null;
  readonly createdBy: string;
  readonly createdAt: Instant;
};

export type RegisteredFor = {
  readonly procedureVersionId?: string;
  readonly artifactHash?: string;
  readonly sandboxRunId?: string;
};

export type StoredContract = {
  readonly id: CctId;
  readonly ref: ContextVersionedRef;
  readonly key: string;
  readonly version: string;
  readonly hash: Sha256;
  readonly body: unknown;
  readonly factSchemaRefs: readonly string[];
  readonly adapterRefs: readonly string[];
  readonly registeredFor: unknown;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly createdBy: string;
  readonly createdAt: Instant;
};

export type NewContract = {
  readonly id: CctId;
  readonly ref: ContextVersionedRef;
  readonly key: string;
  readonly version: string;
  readonly hash: Sha256;
  readonly body: JsonValue;
  readonly factSchemaRefs: readonly string[];
  readonly adapterRefs: readonly string[];
  readonly registeredFor: RegisteredFor;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly createdBy: string;
  readonly createdAt: Instant;
};

/** A stored value the migration's CHECKs should have refused: fail closed. */
function invalidStored(what: string): never {
  throw new KernelInvariantError('context.stored_value_invalid', `stored ${what} is malformed`);
}

const prefixed = <P extends 'fsc' | 'cct'>(prefix: P, value: string): PrefixedId<P> =>
  value.startsWith(`${prefix}_`) ? (value as PrefixedId<P>) : invalidStored(`${prefix} id`);

const hashOf = (value: string): Sha256 =>
  value.startsWith('sha256:') ? (value as Sha256) : invalidStored('hash');

function factSchemaOf(row: Selectable<FactSchemasTable>): StoredFactSchema {
  return {
    id: prefixed('fsc', row.id),
    ref: row.schema_ref as ContextVersionedRef,
    body: row.body,
    hash: hashOf(row.body_hash),
    origin: row.origin,
    providedBy: row.provided_by as ContextVersionedRef | null,
    createdAt: formatInstant(row.created_at),
  };
}

function contractOf(row: Selectable<ContextContractsTable>): StoredContract {
  return {
    id: prefixed('cct', row.id),
    ref: row.contract_ref as ContextVersionedRef,
    key: row.contract_key,
    version: row.contract_version,
    hash: hashOf(row.contract_hash),
    body: row.body,
    factSchemaRefs: row.fact_schema_refs,
    adapterRefs: row.adapter_refs,
    registeredFor: row.registered_for,
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    createdBy: row.created_by,
    createdAt: formatInstant(row.created_at),
  };
}

/** Inserts the schema; null when the tenant already stores its ref. */
export async function insertFactSchema(
  tx: Tx,
  tenantId: TenantId,
  input: NewFactSchema,
): Promise<StoredFactSchema | null> {
  const row = await db(tx)
    .insertInto('fact_schemas')
    .values({
      id: input.id,
      tenant_id: tenantId,
      schema_ref: input.ref,
      schema_key: input.key,
      schema_version: input.version,
      body: JSON.stringify(input.body),
      body_hash: input.hash,
      origin: input.origin,
      provided_by: input.providedBy,
      created_by: input.createdBy,
      created_at: new Date(input.createdAt),
    })
    .onConflict((oc) => oc.doNothing())
    .returningAll()
    .executeTakeFirst();
  return row === undefined ? null : factSchemaOf(row);
}

export async function readFactSchema(
  tx: Tx,
  tenantId: TenantId,
  ref: string,
): Promise<StoredFactSchema | null> {
  const row = await db(tx)
    .selectFrom('fact_schemas')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('schema_ref', '=', ref)
    .executeTakeFirst();
  return row === undefined ? null : factSchemaOf(row);
}

/** Every schema of the tenant, by ref. */
export async function listFactSchemas(
  tx: Tx,
  tenantId: TenantId,
): Promise<readonly StoredFactSchema[]> {
  const rows = await db(tx)
    .selectFrom('fact_schemas')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .orderBy('schema_ref')
    .execute();
  return rows.map(factSchemaOf);
}

/** Inserts the contract; null when a unique key (published or sandbox) already holds it. */
export async function insertContract(
  tx: Tx,
  tenantId: TenantId,
  input: NewContract,
): Promise<StoredContract | null> {
  const row = await db(tx)
    .insertInto('context_contracts')
    .values({
      id: input.id,
      tenant_id: tenantId,
      contract_key: input.key,
      contract_version: input.version,
      contract_ref: input.ref,
      contract_hash: input.hash,
      body: JSON.stringify(input.body),
      fact_schema_refs: [...input.factSchemaRefs],
      adapter_refs: [...input.adapterRefs],
      registered_for: JSON.stringify(input.registeredFor),
      data_origin: input.dataOrigin,
      namespace: input.namespace,
      created_by: input.createdBy,
      created_at: new Date(input.createdAt),
    })
    .onConflict((oc) => oc.doNothing())
    .returningAll()
    .executeTakeFirst();
  return row === undefined ? null : contractOf(row);
}

/** The published (non-sandbox) contract of `key@version`, if any. */
export async function findPublishedContract(
  tx: Tx,
  tenantId: TenantId,
  key: string,
  version: string,
): Promise<StoredContract | null> {
  const row = await db(tx)
    .selectFrom('context_contracts')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('contract_key', '=', key)
    .where('contract_version', '=', version)
    .where('data_origin', '<>', 'SANDBOX')
    .executeTakeFirst();
  return row === undefined ? null : contractOf(row);
}

/** The sandbox draft of `key@version` with this content hash, if any. */
export async function findSandboxContract(
  tx: Tx,
  tenantId: TenantId,
  key: string,
  version: string,
  hash: Sha256,
): Promise<StoredContract | null> {
  const row = await db(tx)
    .selectFrom('context_contracts')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('contract_key', '=', key)
    .where('contract_version', '=', version)
    .where('contract_hash', '=', hash)
    .where('data_origin', '=', 'SANDBOX')
    .executeTakeFirst();
  return row === undefined ? null : contractOf(row);
}

export async function findContractById(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredContract | null> {
  const row = await db(tx)
    .selectFrom('context_contracts')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row === undefined ? null : contractOf(row);
}
