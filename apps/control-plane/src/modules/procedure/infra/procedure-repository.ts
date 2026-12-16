import type {
  Instant,
  ProcedureCriticality,
  ProcedurePolicyOverrides,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { ProcedureTables } from './schema.js';

/*
 * `procedures` as the catalog commands and queries read and write it. Every statement names the
 * tenant: RLS repeats the predicate, it does not replace it (S02-DR-054). The app layer validates
 * values; the database bounds them.
 */

const db = (tx: Tx) => moduleDb<ProcedureTables>(tx);

export type StoredProcedure = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly domain: string | null;
  readonly processArea: string | null;
  readonly department: string | null;
  readonly criticality: ProcedureCriticality;
  readonly ownerAccountId: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly templateRef: string | null;
  readonly policyOverrides: ProcedurePolicyOverrides;
  readonly latestPublishedVersionId: string | null;
  readonly latestPublishedSemver: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly revision: number;
};

const COLUMNS = [
  'id',
  'key',
  'name',
  'description',
  'domain',
  'process_area',
  'department',
  'criticality',
  'owner_account_id',
  'status',
  'template_ref',
  'policy_overrides',
  'latest_published_version_id',
  'latest_published_semver',
  'created_by',
  'created_at',
  'updated_at',
  'revision',
] as const;

type Row = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  domain: string | null;
  process_area: string | null;
  department: string | null;
  criticality: ProcedureCriticality;
  owner_account_id: string;
  status: 'ACTIVE' | 'ARCHIVED';
  template_ref: string | null;
  policy_overrides: Record<string, unknown>;
  latest_published_version_id: string | null;
  latest_published_semver: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  revision: string;
};

function procedureOf(row: Row): StoredProcedure {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    domain: row.domain,
    processArea: row.process_area,
    department: row.department,
    criticality: row.criticality,
    ownerAccountId: row.owner_account_id,
    status: row.status,
    templateRef: row.template_ref,
    policyOverrides: row.policy_overrides,
    latestPublishedVersionId: row.latest_published_version_id,
    latestPublishedSemver: row.latest_published_semver,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

export async function readProcedure(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredProcedure | null> {
  const row = await db(tx)
    .selectFrom('procedures')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row === undefined ? null : procedureOf(row);
}

export async function readProcedureByKey(
  tx: Tx,
  tenantId: TenantId,
  key: string,
): Promise<StoredProcedure | null> {
  const row = await db(tx)
    .selectFrom('procedures')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('key', '=', key)
    .executeTakeFirst();
  return row === undefined ? null : procedureOf(row);
}

export type ProcedureFilter = {
  readonly status?: 'ACTIVE' | 'ARCHIVED' | undefined;
  readonly domain?: string | undefined;
  readonly ownerAccountId?: string | undefined;
  readonly text?: string | undefined;
};

/** `%`, `_` and `\` match themselves in an ILIKE pattern built from user text. */
export const likePattern = (text: string): string =>
  `%${text.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;

/**
 * One page of the catalog ordered by name then id, resuming after `after` (name, id). The text
 * filter is a substring match the trigram index on `name` serves.
 */
export async function listProcedureRows(
  tx: Tx,
  tenantId: TenantId,
  filter: ProcedureFilter,
  page: { readonly after: readonly [string, string] | null; readonly fetch: number },
): Promise<StoredProcedure[]> {
  let query = db(tx).selectFrom('procedures').select(COLUMNS).where('tenant_id', '=', tenantId);
  if (filter.status !== undefined) query = query.where('status', '=', filter.status);
  if (filter.domain !== undefined) query = query.where('domain', '=', filter.domain);
  if (filter.ownerAccountId !== undefined) {
    query = query.where('owner_account_id', '=', filter.ownerAccountId);
  }
  if (filter.text !== undefined) {
    // Backslash is ILIKE's default escape character.
    query = query.where('name', 'ilike', likePattern(filter.text));
  }
  if (page.after !== null) {
    const [name, id] = page.after;
    query = query.where((eb) =>
      eb.or([eb('name', '>', name), eb.and([eb('name', '=', name), eb('id', '>', id)])]),
    );
  }
  const rows = await query.orderBy('name').orderBy('id').limit(page.fetch).execute();
  return rows.map(procedureOf);
}

/** Inserts an `ACTIVE` procedure at revision 1; `false` when the tenant has the key already. */
export async function insertProcedure(
  tx: Tx,
  tenantId: TenantId,
  row: {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly description: string | null;
    readonly domain: string | null;
    readonly processArea: string | null;
    readonly department: string | null;
    readonly criticality: ProcedureCriticality;
    readonly ownerAccountId: string;
    readonly templateRef: string | null;
    readonly policyOverrides: ProcedurePolicyOverrides;
    readonly createdBy: string;
    readonly now: Instant;
  },
): Promise<boolean> {
  const inserted = await db(tx)
    .insertInto('procedures')
    .values({
      id: row.id,
      tenant_id: tenantId,
      key: row.key,
      name: row.name,
      description: row.description,
      domain: row.domain,
      process_area: row.processArea,
      department: row.department,
      criticality: row.criticality,
      owner_account_id: row.ownerAccountId,
      template_ref: row.templateRef,
      policy_overrides: JSON.stringify(row.policyOverrides),
      created_by: row.createdBy,
      created_at: row.now,
      updated_at: row.now,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  return inserted !== undefined;
}

export type ProcedureChange = {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly domain?: string | null | undefined;
  readonly processArea?: string | null | undefined;
  readonly department?: string | null | undefined;
  readonly criticality?: ProcedureCriticality | undefined;
  readonly ownerAccountId?: string | undefined;
  readonly status?: 'ACTIVE' | 'ARCHIVED' | undefined;
  readonly policyOverrides?: ProcedurePolicyOverrides | undefined;
};

/**
 * Writes the mutable columns of a procedure the caller locked at `revision` and increments it;
 * `false` when the row is no longer at that revision (S02-DR-020). The key never changes.
 */
export async function writeProcedure(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  change: { readonly revision: number; readonly values: ProcedureChange; readonly now: Instant },
): Promise<boolean> {
  const { values } = change;
  const result = await db(tx)
    .updateTable('procedures')
    .set({
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.description === undefined ? {} : { description: values.description }),
      ...(values.domain === undefined ? {} : { domain: values.domain }),
      ...(values.processArea === undefined ? {} : { process_area: values.processArea }),
      ...(values.department === undefined ? {} : { department: values.department }),
      ...(values.criticality === undefined ? {} : { criticality: values.criticality }),
      ...(values.ownerAccountId === undefined ? {} : { owner_account_id: values.ownerAccountId }),
      ...(values.status === undefined ? {} : { status: values.status }),
      ...(values.policyOverrides === undefined
        ? {}
        : { policy_overrides: JSON.stringify(values.policyOverrides) }),
      updated_at: change.now,
      revision: String(change.revision + 1),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('revision', '=', String(change.revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Versions that still govern or may soon: `IN_REVIEW`, `APPROVED` or `PUBLISHED` (S09-DR-005). */
export async function countGoverningVersions(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
): Promise<number> {
  const row = await db(tx)
    .selectFrom('procedure_versions')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .where('state', 'in', ['IN_REVIEW', 'APPROVED', 'PUBLISHED'])
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/** Abandons the procedure's `OPEN` drafts, locking them first; returns how many (E-29). */
export async function abandonOpenDrafts(
  tx: Tx,
  tenantId: TenantId,
  procedureId: string,
  now: Instant,
): Promise<number> {
  const open = await db(tx)
    .selectFrom('procedure_drafts')
    .select(['id', 'revision'])
    .where('tenant_id', '=', tenantId)
    .where('procedure_id', '=', procedureId)
    .where('status', '=', 'OPEN')
    .forUpdate()
    .execute();
  for (const draft of open) {
    await db(tx)
      .updateTable('procedure_drafts')
      .set({ status: 'ABANDONED', updated_at: now, revision: String(Number(draft.revision) + 1) })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', draft.id)
      .execute();
  }
  return open.length;
}

/** Moves the denormalized latest-published pointer (never used for selection, S09-DR-006). */
export async function writeLatestPublished(
  tx: Tx,
  tenantId: TenantId,
  id: string,
  revision: number,
  latest: { readonly versionId: string; readonly semver: string },
  now: Instant,
): Promise<boolean> {
  const result = await db(tx)
    .updateTable('procedures')
    .set({
      latest_published_version_id: latest.versionId,
      latest_published_semver: latest.semver,
      updated_at: now,
      revision: String(revision + 1),
    })
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .where('revision', '=', String(revision))
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}
