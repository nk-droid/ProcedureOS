import { formatInstant } from '@procedureos/contracts';
import type { Instant, RegisterAttestation, TenantId, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { Selectable } from 'kysely';
import type { ContextTables } from './schema.js';
import type { ContextRegisterAttestationsTable } from './store-schema.js';

/*
 * `context_register_attestations` (migration 0030; T05-016 thin): a register's issue-security
 * attestation, replaced in place by a later check.
 */

const db = (tx: Tx) => moduleDb<ContextTables>(tx);

const attestationOf = (row: Selectable<ContextRegisterAttestationsTable>): RegisterAttestation => ({
  registerKey: row.register_key,
  status: 'ATTESTED',
  projectIds: [...row.project_ids],
  attestedBy: row.attested_by,
  attestedAt: formatInstant(row.attested_at),
  verifiedViaApi: row.verified_via_api,
});

/** The tenant's attestations, by register key. */
export async function listRegisterAttestations(
  tx: Tx,
  tenantId: TenantId,
): Promise<readonly RegisterAttestation[]> {
  const rows = await db(tx)
    .selectFrom('context_register_attestations')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .orderBy('register_key')
    .execute();
  return rows.map(attestationOf);
}

/** One register's attestation, or `null` when no one has attested it. */
export async function findRegisterAttestation(
  tx: Tx,
  tenantId: TenantId,
  registerKey: string,
): Promise<RegisterAttestation | null> {
  const row = await db(tx)
    .selectFrom('context_register_attestations')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('register_key', '=', registerKey)
    .executeTakeFirst();
  return row === undefined ? null : attestationOf(row);
}

export type AttestationWrite = {
  readonly registerKey: string;
  readonly projectIds: readonly string[];
  readonly attestedBy: string;
  readonly verifiedViaApi: boolean;
};

/** Records or replaces a register's attestation; a replacement bumps the revision. */
export async function upsertRegisterAttestation(
  tx: Tx,
  tenantId: TenantId,
  write: AttestationWrite,
  at: Instant,
): Promise<RegisterAttestation> {
  const when = new Date(at);
  const row = await db(tx)
    .insertInto('context_register_attestations')
    .values({
      tenant_id: tenantId,
      register_key: write.registerKey,
      project_ids: [...write.projectIds],
      attested_by: write.attestedBy,
      attested_at: when,
      verified_via_api: write.verifiedViaApi,
      revision: 1,
      updated_at: when,
    })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'register_key']).doUpdateSet((eb) => ({
        project_ids: eb.ref('excluded.project_ids'),
        attested_by: eb.ref('excluded.attested_by'),
        attested_at: eb.ref('excluded.attested_at'),
        verified_via_api: eb.ref('excluded.verified_via_api'),
        revision: eb(eb.ref('context_register_attestations.revision'), '+', 1),
        updated_at: eb.ref('excluded.updated_at'),
      })),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return attestationOf(row);
}
