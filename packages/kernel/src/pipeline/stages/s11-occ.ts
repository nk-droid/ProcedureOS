import type { ExpectedRevision, FieldError, Remediation, Tx } from '@procedureos/contracts';
import type { AggregateLockRegistry } from '../../db/aggregate-locks.js';
import { compareExpected } from '../../idempotency/request-hash.js';
import { fieldError } from '../field-errors.js';
import { StageRejection, validationFailed } from '../rejection.js';

export const STALE_REVISION_REMEDIATION: Remediation = Object.freeze({
  kind: 'REFRESH',
  messageKey: 'pos.remediation.refresh',
});

/** Revisions read under lock at S11, keyed `aggregate:id`. */
export type LockedRevisions = ReadonlyMap<string, number>;

/**
 * S11 (S02-DR-020): locks every `expected` aggregate in `(aggregate, id)` order, so concurrent
 * commands cannot deadlock, then compares revisions. An aggregate without a registered lock →
 * `VALIDATION_FAILED`; a missing row → `NOT_FOUND`; any mismatch → `CONFLICT_STALE_REVISION` with a
 * `STALE` field error per stale entry and a `REFRESH` remediation.
 */
export async function lockExpected(
  tx: Tx,
  expected: readonly ExpectedRevision[],
  locks: Pick<AggregateLockRegistry, 'has' | 'lock'>,
): Promise<LockedRevisions> {
  const unknown = expected.flatMap((entry, index) =>
    locks.has(entry.aggregate)
      ? []
      : [fieldError(['expected', index, 'aggregate'], 'INVALID_ENUM')],
  );
  if (unknown.length > 0) throw validationFailed('S11', unknown);

  const revisions = new Map<string, number>();
  const stale: number[] = [];
  const ordered = expected.map((entry, index) => ({ entry, index }));
  ordered.sort((a, b) => compareExpected(a.entry, b.entry));
  for (const { entry, index } of ordered) {
    const locked = await locks.lock(tx, entry.aggregate, entry.id);
    if (locked === null) {
      throw new StageRejection('S11', 'NOT_FOUND', { reason: 'EXPECTED_NOT_FOUND' });
    }
    revisions.set(`${entry.aggregate}:${entry.id}`, locked.revision);
    if (locked.revision !== entry.revision) stale.push(index);
  }
  if (stale.length > 0) {
    const fieldErrors: FieldError[] = stale
      .sort((a, b) => a - b)
      .map((index) => fieldError(['expected', index], 'STALE'));
    throw new StageRejection('S11', 'CONFLICT_STALE_REVISION', {
      fieldErrors,
      remediation: STALE_REVISION_REMEDIATION,
      reason: 'STALE_REVISION',
    });
  }
  return revisions;
}
