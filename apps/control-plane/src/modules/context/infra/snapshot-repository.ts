import { ContextSnapshot, formatInstant } from '@procedureos/contracts';
import type {
  CssId,
  Instant,
  ObservedObject,
  SourceCoverage,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import { coverageOf } from '../domain/snapshot-builder.js';
import type { BuiltSnapshot, SourceRecord } from '../domain/snapshot-builder.js';
import type { ReuseKey } from '../domain/freshness.js';
import type { ContextTables } from './schema.js';
import type { ContextSnapshotSourcesTable } from './store-schema.js';

/*
 * `context_snapshots`, `context_snapshot_sources` and `context_facts` (migration 0023, S05 design
 * §3.7 – 3.9). Insert-only: a snapshot, its sources and its facts are written once, in the
 * caller's transaction, and read back as the contract's `ContextSnapshot`. Every statement names
 * the tenant; RLS repeats the predicate.
 */

const db = (tx: Tx) => moduleDb<ContextTables>(tx);
const iso = (d: Date) => formatInstant(d);
const date = (i: Instant) => new Date(i);

/** Writes the snapshot, its sources and one row per fact field; `factId` mints `cfa_` IDs. */
export async function insertSnapshot(
  tx: Tx,
  tenantId: TenantId,
  built: BuiltSnapshot,
  factId: () => string,
): Promise<void> {
  const s = built.snapshot;
  await db(tx)
    .insertInto('context_snapshots')
    .values({
      id: s.id,
      tenant_id: tenantId,
      purpose: s.purpose,
      checkpoint: s.checkpoint ?? null,
      run_id: s.runId ?? null,
      contract_id: s.contract.id,
      contract_hash: s.contract.hash,
      scope_kind: s.scope.ref.kind,
      scope_ref: JSON.stringify(s.scope.ref),
      scope_hash: s.scope.hash,
      scope_resolution: JSON.stringify(s.scope.resolution),
      access_context: s.evaluation.accessContext,
      principal_kind: s.evaluation.principalKind,
      principal_ref: s.evaluation.principalRef,
      evaluation_time: date(s.evaluation.evaluationTime),
      checked_at: date(s.evaluation.checkedAt),
      fresh_until: s.evaluation.freshUntil === null ? null : date(s.evaluation.freshUntil),
      state: s.state,
      state_reasons: [...s.stateReasons],
      policy: JSON.stringify(s.policy),
      applied_defaults: JSON.stringify(s.appliedDefaults),
      versions: JSON.stringify(s.versions),
      discovery_summary: JSON.stringify(s.discovery),
      consistency: JSON.stringify(s.consistency),
      previous_snapshot_id: s.previousSnapshotId ?? null,
      changed_fields: [...s.changedFields],
      reused_from_snapshot_id: s.reusedFromSnapshotId ?? null,
      discovery_snapshot_ids: [...built.discoverySnapshotIds],
      live: s.live,
      sandbox: s.sandbox,
      data_origin: s.dataOrigin,
      namespace: s.namespace ?? null,
      snapshot_hash: s.hash,
      correlation_id: built.correlationId,
      created_at: date(built.createdAt),
    })
    .execute();
  if (built.sources.length > 0) {
    await db(tx)
      .insertInto('context_snapshot_sources')
      .values(
        built.sources.map((src) => ({
          tenant_id: tenantId,
          snapshot_id: s.id,
          source_key: src.sourceKey,
          role: src.role,
          adapter_ref: src.adapterRef,
          adapter_kind: src.adapterKind,
          coverage: src.coverage,
          reasons: [...src.reasons],
          declared_scope: JSON.stringify(src.declaredScope),
          access_context: src.accessContext,
          principal_ref: src.principalRef,
          call_path: src.callPath ?? null,
          upstream_query_id: src.upstreamQueryId ?? null,
          checked_at: date(src.checkedAt),
          max_age_seconds: src.maxAgeSeconds ?? null,
          fresh_until: src.freshUntil === undefined ? null : date(src.freshUntil),
          duration_ms: src.durationMs,
          pages_fetched: src.pagesFetched,
          records_returned: src.recordsReturned,
          candidate_count: src.candidateCount ?? null,
          truncated: src.truncated,
          truncation_reason: src.truncationReason ?? null,
          unsupported_fields: [...src.unsupportedFields],
          missing_scopes: [...src.missingScopes],
          query_fingerprint: src.queryFingerprint ?? null,
          outcome: src.outcome,
          observed_objects: JSON.stringify(src.observed),
          observed_object_keys: src.observed.map((o) => o.key as string),
          default_applied: src.defaultApplied,
          live: src.live,
        })),
      )
      .execute();
  }
  const facts = Object.entries(s.facts).flatMap(([factName, fact]) =>
    Object.entries(fact.fields).map(([fieldName, field]) => ({
      factName,
      schemaRef: fact.schemaRef,
      required: fact.required,
      fieldName,
      field,
    })),
  );
  if (facts.length === 0) return;
  // One row per field keeps per-field provenance queryable (S05-D9).
  await db(tx)
    .insertInto('context_facts')
    .values(
      facts.map(({ factName, schemaRef, required, fieldName, field }) => ({
        id: factId(),
        tenant_id: tenantId,
        snapshot_id: s.id,
        fact_name: factName,
        schema_ref: schemaRef,
        field_name: fieldName,
        required,
        value: field.value === null ? null : JSON.stringify(field.value),
        value_state: field.valueState,
        reasons: [...field.reasons],
        provenance_class: field.provenanceClass,
        query_methods: [...field.queryMethods],
        discovery_methods: [...field.discoveryMethods],
        verification_status: field.verificationStatus,
        graph_attributed: field.graphAttributed,
        source_refs: JSON.stringify(field.sourceRefs),
        inclusion: JSON.stringify(field.inclusion),
        created_at: date(built.createdAt),
      })),
    )
    .execute();
}

export type StoredSnapshot = BuiltSnapshot;

type SourceRow = Selectable<ContextSnapshotSourcesTable>;

function sourceOf(row: SourceRow): SourceRecord {
  const coverage = {
    sourceKey: row.source_key,
    role: row.role,
    adapterRef: row.adapter_ref,
    coverage: row.coverage,
    reasons: row.reasons,
    declaredScope: row.declared_scope,
    accessContext: row.access_context,
    checkedAt: iso(row.checked_at),
    ...(row.max_age_seconds === null ? {} : { maxAgeSeconds: row.max_age_seconds }),
    ...(row.fresh_until === null ? {} : { freshUntil: iso(row.fresh_until) }),
    durationMs: row.duration_ms,
    recordsReturned: row.records_returned,
    truncated: row.truncated,
    ...(row.truncation_reason === null ? {} : { truncationReason: row.truncation_reason }),
    ...(row.call_path === null ? {} : { callPath: row.call_path }),
    live: row.live,
  } as SourceCoverage;
  return {
    ...coverage,
    adapterKind: row.adapter_kind,
    outcome: row.outcome as SourceRecord['outcome'],
    principalRef: row.principal_ref,
    pagesFetched: row.pages_fetched,
    ...(row.candidate_count === null ? {} : { candidateCount: row.candidate_count }),
    unsupportedFields: row.unsupported_fields,
    missingScopes: row.missing_scopes,
    ...(row.query_fingerprint === null
      ? {}
      : { queryFingerprint: row.query_fingerprint as SourceRecord['queryFingerprint'] & string }),
    ...(row.upstream_query_id === null ? {} : { upstreamQueryId: row.upstream_query_id }),
    defaultApplied: row.default_applied,
    observed: row.observed_objects as ObservedObject[],
  };
}

/** A stored snapshot with its sources, validated against the contract; `null` if absent. */
export async function readSnapshot(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredSnapshot | null> {
  const row = await db(tx)
    .selectFrom('context_snapshots as s')
    .innerJoin('context_contracts as c', (join) =>
      join.onRef('c.id', '=', 's.contract_id').onRef('c.tenant_id', '=', 's.tenant_id'),
    )
    .selectAll('s')
    .select(['c.contract_ref', 'c.contract_version'])
    .where('s.tenant_id', '=', tenantId)
    .where('s.id', '=', id)
    .executeTakeFirst();
  if (row === undefined) return null;
  const sourceRows = await db(tx)
    .selectFrom('context_snapshot_sources')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('snapshot_id', '=', id)
    .orderBy('source_key')
    .execute();
  const factRows = await db(tx)
    .selectFrom('context_facts')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('snapshot_id', '=', id)
    .orderBy('id')
    .execute();
  const facts: Record<
    string,
    { schemaRef: string; required: boolean; state: unknown; fields: Record<string, unknown> }
  > = {};
  for (const f of factRows) {
    const fact = (facts[f.fact_name] ??= {
      schemaRef: f.schema_ref,
      required: f.required,
      state: null,
      fields: {},
    });
    fact.fields[f.field_name] = {
      value: f.value,
      valueState: f.value_state,
      reasons: f.reasons,
      provenanceClass: f.provenance_class,
      queryMethods: f.query_methods,
      discoveryMethods: f.discovery_methods,
      verificationStatus: f.verification_status,
      graphAttributed: f.graph_attributed,
      sourceRefs: f.source_refs,
      inclusion: f.inclusion,
    };
    if (f.field_name === 'state') fact.state = f.value;
  }
  const sources = sourceRows.map(sourceOf);
  const snapshot = ContextSnapshot.parse({
    id: row.id,
    purpose: row.purpose,
    ...(row.checkpoint === null ? {} : { checkpoint: row.checkpoint }),
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    contract: { id: row.contract_id, ref: row.contract_ref, hash: row.contract_hash },
    scope: { ref: row.scope_ref, hash: row.scope_hash, resolution: row.scope_resolution },
    evaluation: {
      accessContext: row.access_context,
      principalKind: row.principal_kind,
      principalRef: row.principal_ref,
      evaluationTime: iso(row.evaluation_time),
      checkedAt: iso(row.checked_at),
      freshUntil: row.fresh_until === null ? null : iso(row.fresh_until),
    },
    state: row.state,
    stateReasons: row.state_reasons,
    facts,
    sources: sources.map(coverageOf),
    appliedDefaults: row.applied_defaults,
    versions: row.versions,
    discovery: row.discovery_summary,
    consistency: row.consistency,
    policy: row.policy,
    ...(row.previous_snapshot_id === null ? {} : { previousSnapshotId: row.previous_snapshot_id }),
    changedFields: row.changed_fields,
    ...(row.reused_from_snapshot_id === null
      ? {}
      : { reusedFromSnapshotId: row.reused_from_snapshot_id }),
    live: row.live,
    sandbox: row.sandbox,
    dataOrigin: row.data_origin,
    ...(row.namespace === null ? {} : { namespace: row.namespace }),
    hash: row.snapshot_hash,
  });
  return {
    snapshot,
    sources,
    contractVersion: row.contract_version,
    correlationId: row.correlation_id,
    discoverySnapshotIds: row.discovery_snapshot_ids as CssId[],
    createdAt: iso(row.created_at),
  };
}

/** The newest reusable CHECKPOINT snapshot for the key, through `ix_css_reuse` (S05-DR-111). */
export async function findReusableSnapshot(
  tx: Tx,
  tenantId: TenantId,
  key: ReuseKey,
  now: Instant,
): Promise<StoredSnapshot | null> {
  const row = await db(tx)
    .selectFrom('context_snapshots')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('purpose', '=', 'CHECKPOINT')
    .where('contract_id', '=', key.contractId)
    .where('contract_hash', '=', key.contractHash)
    .where('scope_hash', '=', key.scopeHash)
    .where('checkpoint', '=', key.checkpoint as never)
    .where('principal_ref', '=', key.principalRef)
    .where('access_context', '=', key.accessContext)
    .where('sandbox', '=', false)
    .where('fresh_until', '>', date(now))
    .orderBy('fresh_until', 'desc')
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row === undefined ? null : readSnapshot(tx, tenantId, row.id);
}

/** The latest snapshot of a run and contract (S05-DR-132), for `previousSnapshotId`. */
export async function latestRunSnapshot(
  tx: Tx,
  tenantId: TenantId,
  runId: string,
  contractId: string,
): Promise<StoredSnapshot | null> {
  const row = await db(tx)
    .selectFrom('context_snapshots')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('run_id', '=', runId)
    .where('contract_id', '=', contractId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row === undefined ? null : readSnapshot(tx, tenantId, row.id);
}
