import type { Clock, Instant, JsonValue, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type {
  AdapterHealthStatus,
  AdapterHealthTable,
  HealthCheckSource,
  IntegrationTables,
} from './schema.js';
import {
  bigintNumber,
  instant,
  jsonArray,
  jsonObject,
  jsonText,
  nullableInstant,
  prefixed,
} from './stored.js';
import type { JsonObject } from './stored.js';

type HealthRow = Selectable<AdapterHealthTable>;

export type AdapterHealthCheck = {
  readonly tenantId: TenantId;
  readonly connectionId: PrefixedId<'ixn'>;
  /** e.g. `reachability`, `scope_probe:<scope>`, `project_access:<projectId>`. */
  readonly checkKey: string;
  readonly adapterKey: string;
  readonly status: AdapterHealthStatus;
  readonly lastCheckedAt: Instant | null;
  readonly lastSuccessAt: Instant | null;
  readonly lastFailureAt: Instant | null;
  readonly consecutiveFailures: number;
  readonly latencyP95Ms1h: number | null;
  readonly errorRate1h: number | null;
  /** `PermissionGap[]` (S15 design §3.4). */
  readonly permissionGaps: JsonValue[];
  /** `{messageKey, since}[]`. */
  readonly knownLimitations: JsonValue[];
  /** Sanitized `{lastErrorCode?, probeEndpointKey?}`. */
  readonly detail: JsonObject;
  readonly checkedBy: HealthCheckSource;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
  readonly revision: number;
};

/** The full state of one check after it ran; it replaces the stored state. */
export type AdapterHealthReport = {
  readonly connectionId: PrefixedId<'ixn'>;
  readonly checkKey: string;
  readonly adapterKey: string;
  readonly status: AdapterHealthStatus;
  readonly lastCheckedAt: Instant | null;
  readonly lastSuccessAt: Instant | null;
  readonly lastFailureAt: Instant | null;
  readonly consecutiveFailures: number;
  readonly latencyP95Ms1h?: number | null;
  readonly errorRate1h?: number | null;
  readonly permissionGaps?: readonly JsonValue[];
  readonly knownLimitations?: readonly JsonValue[];
  readonly detail?: JsonObject;
  readonly checkedBy: HealthCheckSource;
};

const db = (tx: Tx) => moduleDb<IntegrationTables>(tx);

function toCheck(row: HealthRow): AdapterHealthCheck {
  return {
    tenantId: prefixed('tnt', row.tenant_id),
    connectionId: prefixed('ixn', row.connection_id),
    checkKey: row.check_key,
    adapterKey: row.adapter_key,
    status: row.status,
    lastCheckedAt: nullableInstant(row.last_checked_at),
    lastSuccessAt: nullableInstant(row.last_success_at),
    lastFailureAt: nullableInstant(row.last_failure_at),
    consecutiveFailures: row.consecutive_failures,
    latencyP95Ms1h: row.latency_p95_ms_1h,
    errorRate1h: row.error_rate_1h === null ? null : Number(row.error_rate_1h),
    permissionGaps: jsonArray(row.permission_gaps, 'permission gaps'),
    knownLimitations: jsonArray(row.known_limitations, 'known limitations'),
    detail: jsonObject(row.detail, 'health detail'),
    checkedBy: row.checked_by,
    createdAt: instant(row.created_at),
    updatedAt: instant(row.updated_at),
    revision: bigintNumber(row.revision),
  };
}

/**
 * `adapter_health` (migration 0012, S15 design §3.4), keyed by (tenant, connection, check). Every
 * statement repeats the tenant predicate RLS enforces; `tenantId` must be the transaction's tenant.
 */
export class AdapterHealthRepository {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async find(
    tx: Tx,
    tenantId: TenantId,
    connectionId: string,
    checkKey: string,
  ): Promise<AdapterHealthCheck | null> {
    const row = await db(tx)
      .selectFrom('adapter_health')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('connection_id', '=', connectionId)
      .where('check_key', '=', checkKey)
      .executeTakeFirst();
    return row === undefined ? null : toCheck(row);
  }

  async listByConnection(
    tx: Tx,
    tenantId: TenantId,
    connectionId: string,
  ): Promise<AdapterHealthCheck[]> {
    const rows = await db(tx)
      .selectFrom('adapter_health')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('connection_id', '=', connectionId)
      .orderBy('check_key')
      .execute();
    return rows.map(toCheck);
  }

  /** Writes the check's state: inserts the first report, then replaces it and bumps the revision. */
  async record(
    tx: Tx,
    tenantId: TenantId,
    report: AdapterHealthReport,
  ): Promise<AdapterHealthCheck> {
    const now = this.#clock.now();
    const row = await db(tx)
      .insertInto('adapter_health')
      .values({
        tenant_id: tenantId,
        connection_id: report.connectionId,
        check_key: report.checkKey,
        adapter_key: report.adapterKey,
        status: report.status,
        last_checked_at: report.lastCheckedAt,
        last_success_at: report.lastSuccessAt,
        last_failure_at: report.lastFailureAt,
        consecutive_failures: report.consecutiveFailures,
        latency_p95_ms_1h: report.latencyP95Ms1h ?? null,
        error_rate_1h: report.errorRate1h ?? null,
        permission_gaps: jsonText([...(report.permissionGaps ?? [])]),
        known_limitations: jsonText([...(report.knownLimitations ?? [])]),
        detail: jsonText(report.detail ?? {}),
        checked_by: report.checkedBy,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'connection_id', 'check_key']).doUpdateSet((eb) => ({
          status: eb.ref('excluded.status'),
          last_checked_at: eb.ref('excluded.last_checked_at'),
          last_success_at: eb.ref('excluded.last_success_at'),
          last_failure_at: eb.ref('excluded.last_failure_at'),
          consecutive_failures: eb.ref('excluded.consecutive_failures'),
          latency_p95_ms_1h: eb.ref('excluded.latency_p95_ms_1h'),
          error_rate_1h: eb.ref('excluded.error_rate_1h'),
          permission_gaps: eb.ref('excluded.permission_gaps'),
          known_limitations: eb.ref('excluded.known_limitations'),
          detail: eb.ref('excluded.detail'),
          checked_by: eb.ref('excluded.checked_by'),
          updated_at: eb.ref('excluded.updated_at'),
          revision: eb('adapter_health.revision', '+', eb.lit(1).$castTo<string>()),
        })),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    return toCheck(row);
  }
}
