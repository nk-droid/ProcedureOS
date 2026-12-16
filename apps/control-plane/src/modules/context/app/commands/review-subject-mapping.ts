import {
  ReviewSubjectMappingPayload,
  ReviewSubjectMappingResult,
  SUBJECT_MAPPING_AGGREGATE,
  SubjectMappingChanged,
} from '@procedureos/contracts';
import type {
  Instant,
  ReviewSubjectMappingResult as Result,
  SmpId,
  TrustedContext,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { conflictingRows, duplicateRow } from '../../domain/mapping-conflicts.js';
import {
  findSubjectMapping,
  hasSuccessor,
  insertSubjectMapping,
  listActiveForValue,
  lockMappingWrites,
  setConflictStatus,
  setSubjectMappingStatus,
} from '../../infra/subject-mapping-repository.js';
import type { StoredSubjectMapping } from '../../infra/subject-mapping-repository.js';

const ReviewAudit = z.object({
  mappingId: ReviewSubjectMappingPayload.shape.mappingId,
  decision: ReviewSubjectMappingPayload.shape.decision,
});

const accountOf = (proposedBy: string): string => proposedBy.replace(/^user:/, '');

/**
 * Facts for the IF-09 separation-of-duties check. The mapping's proposer stands in as the
 * requester and initiator of a scope resolution, so the locked `REQUESTER_SELF_APPROVAL` rule
 * (S03-DR-053) refuses a reviewer who is the proposer, with no second SoD engine (INV-04).
 */
function mappingResource(row: StoredSubjectMapping, loadedAt: Instant) {
  const proposer = accountOf(row.proposedBy);
  return {
    ref: { kind: 'QUALIFICATION_SCOPE' as const, id: row.lineageId },
    facts: {
      kind: 'QUALIFICATION_SCOPE' as const,
      id: row.lineageId,
      execution: {
        runId: row.id,
        procedureId: row.lineageId,
        versionId: row.id,
        requesterAccountId: proposer,
        initiatorAccountId: proposer,
        ownerAccountIds: [],
        participantAccountIds: [proposer],
        procedureOwnerAccountIds: [],
        policies: { requesterSelfApproval: 'forbidden' as const },
      },
      loadedAt,
      loadedBy: 'context',
    },
  };
}

function stale(reason: string): DomainRejection {
  return new DomainRejection('CONFLICT_STALE_REVISION', {
    fieldErrors: [fieldError(['payload', 'mappingId'], 'STALE')],
    reason,
  });
}

/**
 * `reviewSubjectMapping` (S05 design §4.3, T05-009 thin; S05-DR-053, -054): a second person
 * approves or rejects a `PENDING_REVIEW` proposal. `scope.resolve.override` is controlled, users
 * only, and IF-09 refuses the proposer (`REQUESTER_SELF_APPROVAL`). Approval writes the next
 * version of the lineage as `REVIEWED_MAPPING` `ACTIVE`, leaves the proposal row as the record of the proposal (its status cannot change once a reviewer is set; a pending row with a successor is decided),
 * and then, serialized per external value, looks for other establishing mappings of the value
 * with another canonical ID: when there are any, every involved row is flagged
 * `CONFLICT_DETECTED` and resolution reports `CONFLICT` instead of choosing (S05-DR-054).
 * A proposal that is no longer pending is `CONFLICT_STALE_REVISION`.
 */
export function reviewSubjectMappingCommand() {
  return defineCommand({
    name: 'reviewSubjectMapping',
    payload: ReviewSubjectMappingPayload,
    result: ReviewSubjectMappingResult,
    permission: 'scope.resolve.override',
    auditPayload: ReviewAudit,

    async resource(tx, { mappingId }, ctx: TrustedContext) {
      const row = await findSubjectMapping(tx, ctx.tenantId, mappingId);
      return row === null ? null : mappingResource(row, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new DomainRejection('FORBIDDEN', { reason: 'USER_PRINCIPAL_REQUIRED' });
      }
      const tenantId = trusted.tenantId;
      const reviewer = `user:${trusted.principal.accountId}`;
      const proposal = await findSubjectMapping(ctx.tx, tenantId, payload.mappingId);
      if (proposal === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'MAPPING_NOT_FOUND' });
      const lookup = {
        canonicalKind: proposal.canonicalKind,
        externalSystem: proposal.externalSystem,
        externalRefType: proposal.externalRefType,
        externalFieldKey: proposal.externalFieldKey ?? undefined,
        externalValue: proposal.externalValue,
      };
      await lockMappingWrites(ctx.tx, tenantId);
      // Re-read under the lock: a concurrent review may have decided it.
      const current = await findSubjectMapping(ctx.tx, tenantId, proposal.id);
      if (
        current?.status !== 'PENDING_REVIEW' ||
        (await hasSuccessor(ctx.tx, tenantId, current.id))
      ) {
        throw stale('MAPPING_NOT_PENDING');
      }

      const emit = (row: StoredSubjectMapping, change: 'REVIEWED' | 'CONFLICT_DETECTED') => {
        ctx.emit({
          eventType: SubjectMappingChanged.type,
          schemaVersion: SubjectMappingChanged.schemaVersion,
          aggregate: { type: SUBJECT_MAPPING_AGGREGATE, id: row.lineageId, revision: row.version },
          data: {
            mappingId: row.id,
            lineageId: row.lineageId,
            version: row.version,
            canonicalKind: row.canonicalKind,
            change,
          },
        });
      };

      if (payload.decision === 'REJECT') {
        const rejected = await setSubjectMappingStatus(
          ctx.tx,
          tenantId,
          current.id,
          'REJECTED',
          ctx.now,
        );
        if (rejected === null) throw stale('MAPPING_NOT_PENDING');
        return {
          result: {
            mappingId: rejected.id,
            lineageId: rejected.lineageId,
            version: rejected.version,
            status: rejected.status,
            conflictStatus: rejected.conflictStatus,
            conflictingMappingIds: [],
          },
          revisions: {},
        };
      }

      const active = await listActiveForValue(ctx.tx, tenantId, lookup);
      if (duplicateRow(current, active) !== undefined) {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'mappingId'], 'CUSTOM:MAPPING_ALREADY_ACTIVE')],
          reason: 'MAPPING_ALREADY_ACTIVE',
        });
      }
      const conflicts = conflictingRows(current, active);
      const approved = await insertSubjectMapping(ctx.tx, tenantId, {
        id: ctx.ids.nextAt('smp', ctx.now),
        supersedes: { id: current.id, lineageId: current.lineageId, version: current.version },
        canonicalKind: current.canonicalKind,
        canonicalId: current.canonicalId,
        externalSystem: current.externalSystem,
        externalRefType: current.externalRefType,
        externalFieldKey: current.externalFieldKey,
        externalValue: current.externalValue,
        mappingMethod: 'REVIEWED_MAPPING',
        rationale: payload.rationale,
        proposedBy: current.proposedBy,
        proposedAt: current.proposedAt,
        reviewedBy: reviewer,
        reviewedAt: ctx.now,
        validFrom: current.validFrom,
        validUntil: current.validUntil,
        status: 'ACTIVE',
        createdAt: ctx.now,
      });
      emit(approved, 'REVIEWED');

      let flagged = approved;
      const conflictingMappingIds: SmpId[] = [];
      if (conflicts.length > 0) {
        const ids = [approved.id, ...conflicts.map((c) => c.id)];
        const rows = await setConflictStatus(ctx.tx, tenantId, ids, 'CONFLICT_DETECTED', ctx.now);
        for (const row of rows) {
          conflictingMappingIds.push(row.id);
          emit(row, 'CONFLICT_DETECTED');
          if (row.id === approved.id) flagged = row;
        }
      }
      return {
        result: {
          mappingId: flagged.id,
          lineageId: flagged.lineageId,
          version: flagged.version,
          status: flagged.status,
          conflictStatus: flagged.conflictStatus,
          conflictingMappingIds,
        },
        revisions: {},
      };
    },
  });
}
