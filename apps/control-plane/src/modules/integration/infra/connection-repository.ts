import type {
  AggregateLock,
  Clock,
  DataOrigin,
  Instant,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, TenantRepository, moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type {
  IntegrationConnectionStatus,
  IntegrationConnectionsTable,
  IntegrationProvider,
  IntegrationTables,
  PersistedAdapterMode,
} from './schema.js';
import { bigintNumber, compact, instant, jsonObject, jsonText, prefixed } from './stored.js';
import type { JsonObject } from './stored.js';

type ConnectionRow = Selectable<IntegrationConnectionsTable>;

const COLUMNS = [
  'id',
  'provider',
  'adapter_key',
  'adapter_version',
  'mode',
  'status',
  'config',
  'config_hash',
  'secret_ref',
  'capabilities',
  'data_origin',
  'namespace',
  'created_by',
  'updated_by',
  'created_at',
  'updated_at',
  'revision',
] as const satisfies readonly (keyof ConnectionRow)[];

export type IntegrationConnection = {
  readonly id: PrefixedId<'ixn'>;
  readonly tenantId: TenantId;
  readonly provider: IntegrationProvider;
  readonly adapterKey: string;
  readonly adapterVersion: string;
  readonly mode: PersistedAdapterMode;
  readonly status: IntegrationConnectionStatus;
  /** Provider config (S15 design §3.1.1); the module's Zod schemas validate it. */
  readonly config: JsonObject;
  readonly configHash: string;
  readonly secretRef: string | null;
  readonly capabilities: JsonObject;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
  readonly revision: number;
};

export type NewIntegrationConnection = {
  readonly id: PrefixedId<'ixn'>;
  readonly provider: IntegrationProvider;
  readonly adapterKey: string;
  readonly adapterVersion: string;
  readonly mode?: PersistedAdapterMode;
  readonly status?: IntegrationConnectionStatus;
  readonly config: JsonObject;
  readonly configHash: string;
  readonly secretRef?: string | null;
  readonly capabilities: JsonObject;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string | null;
  /** Principal reference, e.g. `app:LIFECYCLE` or `user:<accountId>`. */
  readonly createdBy: string;
};

export type IntegrationConnectionPatch = {
  readonly adapterVersion?: string;
  readonly mode?: PersistedAdapterMode;
  readonly status?: IntegrationConnectionStatus;
  readonly config?: JsonObject;
  readonly configHash?: string;
  readonly secretRef?: string | null;
  readonly capabilities?: JsonObject;
  readonly updatedBy: string;
};

export type InsertedConnection = {
  readonly connection: IntegrationConnection;
  /** False when the tenant already had a connection for the adapter key. */
  readonly created: boolean;
};

const db = (tx: Tx) => moduleDb<IntegrationTables>(tx);

function toConnection(row: ConnectionRow): IntegrationConnection {
  return {
    id: prefixed('ixn', row.id),
    tenantId: prefixed('tnt', row.tenant_id),
    provider: row.provider,
    adapterKey: row.adapter_key,
    adapterVersion: row.adapter_version,
    mode: row.mode,
    status: row.status,
    config: jsonObject(row.config, 'connection config'),
    configHash: row.config_hash,
    secretRef: row.secret_ref,
    capabilities: jsonObject(row.capabilities, 'connection capabilities'),
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: instant(row.created_at),
    updatedAt: instant(row.updated_at),
    revision: bigintNumber(row.revision),
  };
}

/**
 * `integration_connections` (migration 0009, S15 design §3.1). Reads and OCC updates go through
 * the kernel's {@link TenantRepository}; `tenantId` arguments must be the transaction's tenant, and
 * RLS hides or refuses anything else.
 */
export class IntegrationConnectionRepository {
  readonly #base: TenantRepository<ConnectionRow>;
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#base = new TenantRepository<ConnectionRow>(
      {
        aggregate: 'integration_connection',
        table: 'public.integration_connections',
        columns: COLUMNS,
      },
      clock,
    );
  }

  get aggregateLock(): AggregateLock {
    return this.#base.aggregateLock;
  }

  async findById(tx: Tx, id: string): Promise<IntegrationConnection | null> {
    const row = await this.#base.findById(tx, id);
    return row === null ? null : toConnection(row);
  }

  /** `SELECT … FOR UPDATE`; required before {@link update}. */
  async lock(tx: Tx, id: string): Promise<IntegrationConnection | null> {
    const row = await this.#base.lockById(tx, id);
    return row === null ? null : toConnection(row);
  }

  async findByAdapterKey(
    tx: Tx,
    tenantId: TenantId,
    adapterKey: string,
  ): Promise<IntegrationConnection | null> {
    const row = await db(tx)
      .selectFrom('integration_connections')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('adapter_key', '=', adapterKey)
      .executeTakeFirst();
    return row === undefined ? null : toConnection(row);
  }

  /**
   * Inserts the connection unless the tenant has one for the adapter key, in which case that one
   * is returned: default connections are created on install and again on upgrade (backfill-safe).
   */
  async insertIfAbsent(
    tx: Tx,
    tenantId: TenantId,
    input: NewIntegrationConnection,
  ): Promise<InsertedConnection> {
    const now = this.#clock.now();
    const inserted = await db(tx)
      .insertInto('integration_connections')
      .values({
        id: input.id,
        tenant_id: tenantId,
        provider: input.provider,
        adapter_key: input.adapterKey,
        adapter_version: input.adapterVersion,
        mode: input.mode,
        status: input.status,
        config: jsonText(input.config),
        config_hash: input.configHash,
        secret_ref: input.secretRef,
        capabilities: jsonText(input.capabilities),
        data_origin: input.dataOrigin,
        namespace: input.namespace,
        created_by: input.createdBy,
        updated_by: input.createdBy,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) => oc.constraint('integration_connections_adapter_key').doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted !== undefined) return { connection: toConnection(inserted), created: true };
    const existing = await this.findByAdapterKey(tx, tenantId, input.adapterKey);
    if (existing === null) {
      throw new KernelInvariantError(
        'integration.connection_conflict_unresolved',
        `connection insert for ${input.adapterKey} conflicted but no connection was found`,
      );
    }
    return { connection: existing, created: false };
  }

  /** OCC update of a row locked by {@link lock} in this transaction. */
  async update(
    tx: Tx,
    id: string,
    expectedRevision: number,
    patch: IntegrationConnectionPatch,
  ): Promise<IntegrationConnection> {
    const row = await this.#base.updateWithRevision(
      tx,
      id,
      expectedRevision,
      compact<ConnectionRow>({
        adapter_version: patch.adapterVersion,
        mode: patch.mode,
        status: patch.status,
        config: patch.config === undefined ? undefined : jsonText(patch.config),
        config_hash: patch.configHash,
        secret_ref: patch.secretRef,
        capabilities: patch.capabilities === undefined ? undefined : jsonText(patch.capabilities),
        updated_by: patch.updatedBy,
      }),
    );
    return toConnection(row);
  }
}
