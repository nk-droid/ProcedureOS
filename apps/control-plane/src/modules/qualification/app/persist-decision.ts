import { DomainRejection } from '@procedureos/kernel';
import type { DispositionDerivation, Instant, Tx } from '@procedureos/contracts';
import {
  endRecord,
  ensureScopeVersion,
  insertRecord,
  insertRestrictions,
  linkSuccessor,
} from '../infra/record-repository.js';
import type { RecordWrite, ScopeVersionWrite } from '../infra/record-repository.js';

/*
 * Writes a permitted decision (T13-017, S13-DR-039/-045/-051): the scope version it rests on, the
 * end of the record it supersedes, the new record, the supersession link and the restrictions, in
 * that order, in the command's transaction. The database guards stay the last line: a second
 * record for the decision revision or an overlapping current record is `CONFLICT_STALE_REVISION`.
 */

export type DecisionWrite = {
  readonly tenantId: string;
  readonly scope: ScopeVersionWrite;
  readonly record: RecordWrite;
  readonly derived: DispositionDerivation;
  /** One `qrs_` ID per derived restriction. */
  readonly restrictionIds: readonly string[];
  readonly at: Instant;
};

export async function persistDecision(tx: Tx, w: DecisionWrite): Promise<void> {
  if ((await ensureScopeVersion(tx, w.tenantId, w.scope)) === 'SCOPE_CHANGED') {
    throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'SCOPE_CHANGED' });
  }
  const supersede = w.derived.supersede;
  if (supersede !== null) {
    await endRecord(tx, w.tenantId, {
      recordId: supersede.recordId,
      expectedRevision: supersede.expectedRevision,
      effectiveUntil: supersede.effectiveUntil,
      at: w.at,
    });
  }
  await insertRecord(tx, w.tenantId, w.record);
  if (supersede !== null) {
    await linkSuccessor(tx, w.tenantId, {
      recordId: supersede.recordId,
      successorId: w.record.id,
      at: w.at,
    });
  }
  await insertRestrictions(tx, w.tenantId, {
    recordId: w.record.id,
    restrictions: w.derived.restrictions,
    ids: w.restrictionIds,
    dataOrigin: w.record.dataOrigin,
    namespace: w.record.namespace,
  });
}
