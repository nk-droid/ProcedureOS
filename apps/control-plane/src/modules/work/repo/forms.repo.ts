import { formatInstant } from '@procedureos/contracts';
import type { DataOrigin, Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import type { FormDefinition } from '@procedureos/contracts/work';
import { moduleDb } from '@procedureos/kernel';
import type { WorkTables } from './schema.js';

export type FormRecord = {
  readonly id: PrefixedId<'frm'>;
  readonly formKey: string;
  readonly formVersion: string;
  readonly definition: FormDefinition;
  readonly definitionHash: string;
  readonly createdAt: Instant;
};

export type NewForm = {
  readonly id: PrefixedId<'frm'>;
  readonly formKey: string;
  readonly formVersion: string;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly nodeId: string;
  readonly definition: FormDefinition;
  readonly definitionHash: string;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
};

const db = (tx: Tx) => moduleDb<WorkTables>(tx);

type FormRow = {
  id: string;
  form_key: string;
  form_version: string;
  definition: unknown;
  definition_hash: string;
  created_at: Date;
};

const COLUMNS = [
  'id',
  'form_key',
  'form_version',
  'definition',
  'definition_hash',
  'created_at',
] as const;

const toForm = (row: FormRow): FormRecord => ({
  id: row.id as PrefixedId<'frm'>,
  formKey: row.form_key,
  formVersion: row.form_version,
  definition: row.definition as FormDefinition,
  definitionHash: row.definition_hash,
  createdAt: formatInstant(row.created_at),
});

/**
 * `forms` (design §3.1, insert-only): IR-inline forms are materialized once per
 * `(form_key, form_version)`, where the version is a prefix of the definition hash, so equal
 * content is one row and a changed definition is a new row.
 */
export class FormsRepository {
  /** Inserts the form unless `(form_key, form_version)` exists; returns the stored row. */
  async materialize(tx: Tx, tenantId: TenantId, form: NewForm): Promise<FormRecord> {
    await db(tx)
      .insertInto('forms')
      .values({
        id: form.id,
        tenant_id: tenantId,
        form_key: form.formKey,
        form_version: form.formVersion,
        origin: 'IR_INLINE',
        procedure_version_id: form.procedureVersionId,
        node_id: form.nodeId,
        schema_version: '1',
        definition: JSON.stringify(form.definition),
        definition_hash: form.definitionHash,
        created_by: null,
        data_origin: form.dataOrigin,
        namespace: form.namespace ?? null,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'form_key', 'form_version']).doNothing())
      .execute();
    const stored = await this.getByKeyVersion(tx, tenantId, form.formKey, form.formVersion);
    if (stored === null) throw new Error('form vanished after materialization');
    return stored;
  }

  async getById(tx: Tx, tenantId: TenantId, id: string): Promise<FormRecord | null> {
    const row = await db(tx)
      .selectFrom('forms')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toForm(row);
  }

  /** The newest version of a key; an IR-inline key has one per distinct definition. */
  async getLatestByKey(tx: Tx, tenantId: TenantId, formKey: string): Promise<FormRecord | null> {
    const row = await db(tx)
      .selectFrom('forms')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('form_key', '=', formKey)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .executeTakeFirst();
    return row === undefined ? null : toForm(row);
  }

  async getByKeyVersion(
    tx: Tx,
    tenantId: TenantId,
    formKey: string,
    formVersion: string,
  ): Promise<FormRecord | null> {
    const row = await db(tx)
      .selectFrom('forms')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('form_key', '=', formKey)
      .where('form_version', '=', formVersion)
      .executeTakeFirst();
    return row === undefined ? null : toForm(row);
  }
}
