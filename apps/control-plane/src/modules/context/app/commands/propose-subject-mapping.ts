import {
  ProposeSubjectMappingPayload,
  ProposeSubjectMappingResult,
  SUBJECT_MAPPING_AGGREGATE,
  SubjectMappingChanged,
  isEstablishingMethod,
} from '@procedureos/contracts';
import type { Instant, ProposeSubjectMappingResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { conflictingRows, duplicateRow } from '../../domain/mapping-conflicts.js';
import {
  insertSubjectMapping,
  listActiveForValue,
  lockMappingWrites,
} from '../../infra/subject-mapping-repository.js';

/** The `COMMAND` audit payload: IDs and kinds only; the external value and rationale stay out. */
const ProposeAudit = z.object({
  canonicalKind: ProposeSubjectMappingPayload.shape.canonicalKind,
  canonicalId: ProposeSubjectMappingPayload.shape.canonicalId,
  externalSystem: ProposeSubjectMappingPayload.shape.externalSystem,
  mappingMethod: z.enum(['REVIEWED_MAPPING', 'UNREVIEWED_CANDIDATE']),
});

/**
 * `proposeSubjectMapping` (S05 design §4.3, T05-009 thin; S05-DR-050, -053): a person proposes
 * that an external value stands for a canonical subject. An establishing proposal
 * (`REVIEWED_MAPPING`) waits in `PENDING_REVIEW` and establishes nothing until another person
 * approves it; a candidate (`UNREVIEWED_CANDIDATE`) is recorded `ACTIVE` but never establishes
 * (S05-DR-051). `source.import` (the permission authors hold that applies to the tenant), users only. The result names establishing mappings in force
 * for the same value that point elsewhere; the conflict itself is flagged when the review makes
 * the proposal establishing.
 */
export function proposeSubjectMappingCommand() {
  return defineCommand({
    name: 'proposeSubjectMapping',
    payload: ProposeSubjectMappingPayload,
    result: ProposeSubjectMappingResult,
    permission: 'source.import',
    auditPayload: ProposeAudit,

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new DomainRejection('FORBIDDEN', { reason: 'USER_PRINCIPAL_REQUIRED' });
      }
      const tenantId = trusted.tenantId;
      const validFrom = payload.validFrom ?? ctx.now;
      if (
        payload.validUntil !== undefined &&
        Date.parse(payload.validUntil) <= Date.parse(validFrom)
      ) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'validUntil'], 'CUSTOM:INTERVAL_EMPTY')],
          reason: 'INTERVAL_EMPTY',
        });
      }
      const lookup = {
        canonicalKind: payload.canonicalKind,
        externalSystem: payload.externalSystem,
        externalRefType: payload.externalRefType,
        externalFieldKey: payload.externalFieldKey,
        externalValue: payload.externalValue,
      };
      await lockMappingWrites(ctx.tx, tenantId);
      const active = await listActiveForValue(ctx.tx, tenantId, lookup);
      const establishing = isEstablishingMethod(payload.mappingMethod);
      if (establishing && duplicateRow(payload, active) !== undefined) {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'canonicalId'], 'CUSTOM:MAPPING_ALREADY_ACTIVE')],
          reason: 'MAPPING_ALREADY_ACTIVE',
        });
      }
      const conflicts = establishing
        ? conflictingRows(
            { canonicalId: payload.canonicalId, validFrom, validUntil: payload.validUntil ?? null },
            active,
          )
        : [];

      const proposedAt: Instant = ctx.now;
      const row = await insertSubjectMapping(ctx.tx, tenantId, {
        id: ctx.ids.nextAt('smp', ctx.now),
        canonicalKind: payload.canonicalKind,
        canonicalId: payload.canonicalId,
        externalSystem: payload.externalSystem,
        externalRefType: payload.externalRefType,
        externalFieldKey: payload.externalFieldKey ?? null,
        externalValue: payload.externalValue,
        mappingMethod: payload.mappingMethod,
        suggestedBy: establishing ? null : 'USER',
        rationale: payload.rationale,
        proposedBy: `user:${trusted.principal.accountId}`,
        proposedAt,
        validFrom,
        validUntil: payload.validUntil ?? null,
        status: establishing ? 'PENDING_REVIEW' : 'ACTIVE',
        createdAt: ctx.now,
      });
      ctx.emit({
        eventType: SubjectMappingChanged.type,
        schemaVersion: SubjectMappingChanged.schemaVersion,
        aggregate: { type: SUBJECT_MAPPING_AGGREGATE, id: row.lineageId, revision: row.version },
        data: {
          mappingId: row.id,
          lineageId: row.lineageId,
          version: row.version,
          canonicalKind: row.canonicalKind,
          change: 'PROPOSED',
        },
      });
      return {
        result: {
          mappingId: row.id,
          lineageId: row.lineageId,
          status: row.status,
          conflictsWith: conflicts.map((c) => c.id),
        },
        revisions: {},
      };
    },
  });
}
