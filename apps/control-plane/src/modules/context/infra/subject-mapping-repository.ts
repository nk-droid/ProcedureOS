import { formatInstant, normalizeExternalValue } from '@procedureos/contracts';
import type {
  CanonicalKind,
  DataOrigin,
  ExternalRefType,
  Instant,
  MappingConflictStatus,
  MappingExternalSystem,
  MappingMethod,
  MappingSuggester,
  SmpId,
  SubjectMappingStatus,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type { ContextTables, SubjectMappingsTable } from './schema.js';

/*
 * `subject_mappings` (migration 0019, S05 design §3.4). Rows are versions: content is written
 * once, and only the interval end, status and conflict status change (S05-DR-174). Every
 * statement names the tenant; RLS repeats the predicate (S02-DR-054). Commands (T05-009) decide
 * who may write what; this layer only stores and reads.
 */

const db = (tx: Tx) => moduleDb<ContextTables>(tx);

export type StoredSubjectMapping = {
  readonly id: SmpId;
  readonly lineageId: SmpId;
  readonly version: number;
  readonly supersedesId: SmpId | null;
  readonly canonicalKind: CanonicalKind;
  readonly canonicalId: string;
  readonly externalSystem: MappingExternalSystem;
  readonly externalRefType: ExternalRefType;
  readonly externalFieldKey: string | null;
  readonly externalValue: string;
  readonly externalValueNorm: string;
  readonly mappingMethod: MappingMethod;
  readonly suggestedBy: MappingSuggester | null;
  readonly similarity: number | null;
  readonly rationale: string | null;
  readonly proposedBy: string;
  readonly proposedAt: Instant;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Instant | null;
  readonly validFrom: Instant;
  readonly validUntil: Instant | null;
  readonly status: SubjectMappingStatus;
  readonly conflictStatus: MappingConflictStatus;
  readonly dataOrigin: DataOrigin;
  readonly namespace: string | null;
  readonly updatedAt: Instant;
};

export type NewSubjectMapping = {
  readonly id: SmpId;
  /** The prior version for an edit; absent for a new lineage. */
  readonly supersedes?: Pick<StoredSubjectMapping, 'id' | 'lineageId' | 'version'>;
  readonly canonicalKind: CanonicalKind;
  readonly canonicalId: string;
  readonly externalSystem: MappingExternalSystem;
  readonly externalRefType: ExternalRefType;
  readonly externalFieldKey?: string | null;
  readonly externalValue: string;
  readonly mappingMethod: MappingMethod;
  readonly suggestedBy?: MappingSuggester | null;
  readonly similarity?: number | null;
  readonly rationale?: string | null;
  readonly proposedBy: string;
  readonly proposedAt: Instant;
  readonly reviewedBy?: string | null;
  readonly reviewedAt?: Instant | null;
  readonly validFrom: Instant;
  readonly validUntil?: Instant | null;
  readonly status?: SubjectMappingStatus;
  readonly dataOrigin?: DataOrigin;
  readonly namespace?: string | null;
  readonly createdAt: Instant;
};

/** Selects establishing rows and candidates of one external value and kind. */
export type ExternalValueLookup = {
  readonly canonicalKind: CanonicalKind;
  readonly externalSystem: MappingExternalSystem;
  readonly externalRefType: ExternalRefType;
  readonly externalFieldKey?: string | undefined;
  /** Normalized by the repository (S05-DR-052). */
  readonly externalValue: string;
};

export type CanonicalLookup = {
  readonly canonicalKind: CanonicalKind;
  readonly canonicalId: string;
  readonly externalSystem: MappingExternalSystem;
  readonly externalRefType?: ExternalRefType | undefined;
  readonly externalFieldKey?: string | undefined;
};

function smp(value: string): SmpId {
  if (!value.startsWith('smp_')) {
    throw new KernelInvariantError('context.stored_value_invalid', 'stored smp id is malformed');
  }
  return value as SmpId;
}

const optionalInstant = (value: Date | null): Instant | null =>
  value === null ? null : formatInstant(value);

function mappingOf(row: Selectable<SubjectMappingsTable>): StoredSubjectMapping {
  return {
    id: smp(row.id),
    lineageId: smp(row.lineage_id),
    version: row.version,
    supersedesId: row.supersedes_id === null ? null : smp(row.supersedes_id),
    canonicalKind: row.canonical_kind,
    canonicalId: row.canonical_id,
    externalSystem: row.external_system,
    externalRefType: row.external_ref_type,
    externalFieldKey: row.external_field_key,
    externalValue: row.external_value,
    externalValueNorm: row.external_value_norm,
    mappingMethod: row.mapping_method,
    suggestedBy: row.suggested_by,
    similarity: row.similarity === null ? null : Number(row.similarity),
    rationale: row.rationale,
    proposedBy: row.proposed_by,
    proposedAt: formatInstant(row.proposed_at),
    reviewedBy: row.reviewed_by,
    reviewedAt: optionalInstant(row.reviewed_at),
    validFrom: formatInstant(row.valid_from),
    validUntil: optionalInstant(row.valid_until),
    status: row.status,
    conflictStatus: row.conflict_status,
    dataOrigin: row.data_origin,
    namespace: row.namespace,
    updatedAt: formatInstant(row.updated_at),
  };
}

const date = (value: Instant | null | undefined): Date | null =>
  value === null || value === undefined ? null : new Date(value);

/** Inserts a version: a new lineage, or the next version of `supersedes`. */
export async function insertSubjectMapping(
  tx: Tx,
  tenantId: TenantId,
  input: NewSubjectMapping,
): Promise<StoredSubjectMapping> {
  const row = await db(tx)
    .insertInto('subject_mappings')
    .values({
      id: input.id,
      tenant_id: tenantId,
      lineage_id: input.supersedes?.lineageId ?? input.id,
      version: input.supersedes === undefined ? 1 : input.supersedes.version + 1,
      supersedes_id: input.supersedes?.id ?? null,
      canonical_kind: input.canonicalKind,
      canonical_id: input.canonicalId,
      external_system: input.externalSystem,
      external_ref_type: input.externalRefType,
      external_field_key: input.externalFieldKey ?? null,
      external_value: input.externalValue,
      external_value_norm: normalizeExternalValue(input.externalValue),
      mapping_method: input.mappingMethod,
      suggested_by: input.suggestedBy ?? null,
      similarity: input.similarity ?? null,
      rationale: input.rationale ?? null,
      proposed_by: input.proposedBy,
      proposed_at: new Date(input.proposedAt),
      reviewed_by: input.reviewedBy ?? null,
      reviewed_at: date(input.reviewedAt),
      valid_from: new Date(input.validFrom),
      valid_until: date(input.validUntil),
      status: input.status,
      data_origin: input.dataOrigin,
      namespace: input.namespace ?? null,
      created_at: new Date(input.createdAt),
      updated_at: new Date(input.createdAt),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return mappingOf(row);
}

export async function findSubjectMapping(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredSubjectMapping | null> {
  const row = await db(tx)
    .selectFrom('subject_mappings')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row === undefined ? null : mappingOf(row);
}

/** Whether a later version of the lineage supersedes `id` (a reviewed proposal has one). */
export async function hasSuccessor(tx: Tx, tenantId: TenantId, id: string): Promise<boolean> {
  const row = await db(tx)
    .selectFrom('subject_mappings')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('supersedes_id', '=', id)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Closes an open interval at `validUntil`, optionally moving the row to `SUPERSEDED` or
 * `RETIRED`. Null when the row is missing or already closed.
 */
export async function closeSubjectMapping(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  close: {
    readonly validUntil: Instant;
    readonly status?: 'SUPERSEDED' | 'RETIRED';
    readonly at: Instant;
  },
): Promise<StoredSubjectMapping | null> {
  const row = await db(tx)
    .updateTable('subject_mappings')
    .set({
      valid_until: new Date(close.validUntil),
      updated_at: new Date(close.at),
      ...(close.status === undefined ? {} : { status: close.status }),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('valid_until', 'is', null)
    .returningAll()
    .executeTakeFirst();
  return row === undefined ? null : mappingOf(row);
}

/** Moves a row to another status, e.g. a reviewed proposal to `REJECTED`. */
export async function setSubjectMappingStatus(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  status: SubjectMappingStatus,
  at: Instant,
): Promise<StoredSubjectMapping | null> {
  const row = await db(tx)
    .updateTable('subject_mappings')
    .set({ status, updated_at: new Date(at) })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst();
  return row === undefined ? null : mappingOf(row);
}

/** Flags or clears a conflict on every row named (S05-DR-054); returns the rows updated. */
export async function setConflictStatus(
  tx: Tx,
  tenantId: TenantId,
  ids: readonly string[],
  conflictStatus: MappingConflictStatus,
  at: Instant,
): Promise<readonly StoredSubjectMapping[]> {
  if (ids.length === 0) return [];
  const rows = await db(tx)
    .updateTable('subject_mappings')
    .set({ conflict_status: conflictStatus, updated_at: new Date(at) })
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', [...ids])
    .returningAll()
    .execute();
  return rows.map(mappingOf).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * `ACTIVE` rows of an external value that had begun by `at`, valid or expired, establishing or
 * candidate: what resolution at `at` consults (S05-DR-056, -057). Ordered by id.
 */
export async function lookupByExternalValue(
  tx: Tx,
  tenantId: TenantId,
  lookup: ExternalValueLookup,
  at: Instant,
): Promise<readonly StoredSubjectMapping[]> {
  let query = db(tx)
    .selectFrom('subject_mappings')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('canonical_kind', '=', lookup.canonicalKind)
    .where('external_system', '=', lookup.externalSystem)
    .where('external_value_norm', '=', normalizeExternalValue(lookup.externalValue))
    .where('external_ref_type', '=', lookup.externalRefType)
    .where('status', '=', 'ACTIVE')
    .where('valid_from', '<=', new Date(at));
  query =
    lookup.externalFieldKey === undefined
      ? query.where('external_field_key', 'is', null)
      : query.where('external_field_key', '=', lookup.externalFieldKey);
  const rows = await query.orderBy('id').execute();
  return rows.map(mappingOf);
}

/** `ACTIVE` rows of a canonical subject that had begun by `at`, ordered by id. */
export async function listByCanonical(
  tx: Tx,
  tenantId: TenantId,
  lookup: CanonicalLookup,
  at: Instant,
): Promise<readonly StoredSubjectMapping[]> {
  let query = db(tx)
    .selectFrom('subject_mappings')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('canonical_kind', '=', lookup.canonicalKind)
    .where('canonical_id', '=', lookup.canonicalId)
    .where('external_system', '=', lookup.externalSystem)
    .where('status', '=', 'ACTIVE')
    .where('valid_from', '<=', new Date(at));
  if (lookup.externalRefType !== undefined) {
    query = query.where('external_ref_type', '=', lookup.externalRefType);
  }
  if (lookup.externalFieldKey !== undefined) {
    query = query.where('external_field_key', '=', lookup.externalFieldKey);
  }
  const rows = await query.orderBy('id').execute();
  return rows.map(mappingOf);
}

/** A time after every interval: lists the rows of a value whatever their validity. */
const END_OF_TIME = '9999-12-31T00:00:00.000Z' as Instant;

/** Every `ACTIVE` row of an external value, valid, expired or not yet begun. */
export function listActiveForValue(
  tx: Tx,
  tenantId: TenantId,
  lookup: ExternalValueLookup,
): Promise<readonly StoredSubjectMapping[]> {
  return lookupByExternalValue(tx, tenantId, lookup, END_OF_TIME);
}

/**
 * Serializes the writers of a tenant's mappings for the rest of the transaction (T05-009): the
 * tenant row is locked `FOR NO KEY UPDATE`, as the policy writers do, so two concurrent approvals
 * of one external value read each other's rows and both get flagged. Mapping writes are rare
 * administrative acts, so the tenant-wide scope costs nothing.
 */
export async function lockMappingWrites(tx: Tx, tenantId: TenantId): Promise<void> {
  const row = await db(tx)
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', tenantId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (row === undefined) {
    throw new KernelInvariantError('context.tenant_missing', 'the tenant row is missing');
  }
}
