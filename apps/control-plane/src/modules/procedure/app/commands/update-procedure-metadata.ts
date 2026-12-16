import {
  PROCEDURE_AGGREGATE,
  UpdateProcedureMetadataPayload,
  UpdateProcedureMetadataResult,
} from '@procedureos/contracts';
import type { UpdateProcedureMetadataResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { readProcedure, writeProcedure } from '../../infra/procedure-repository.js';
import type { ProcedureChange } from '../../infra/procedure-repository.js';
import type { TenantPolicyDefaults } from '../../ports/tenant-defaults.js';
import { checkStrengthenOnly, lockedProcedureRevision, procedureResource } from '../catalog.js';

export type UpdateProcedureMetadataDeps = {
  readonly defaults?: TenantPolicyDefaults;
};

/** The audit row names what changed and the new owner and overrides, not free text. */
const UpdateProcedureMetadataAudit = z.object({
  procedureId: UpdateProcedureMetadataPayload.shape.procedureId,
  criticality: UpdateProcedureMetadataPayload.shape.criticality,
  domain: UpdateProcedureMetadataPayload.shape.domain,
  ownerAccountId: UpdateProcedureMetadataPayload.shape.ownerAccountId,
  policyOverrides: UpdateProcedureMetadataPayload.shape.policyOverrides,
});

/**
 * `updateProcedureMetadata` (S09 design §4.1, T09-006; S09-DR-003, 004, 005): name, description,
 * classification, owner and policy overrides of a procedure. `procedure.own` on the procedure,
 * `expected` names it. The key never changes. An archived procedure is read-only; overrides
 * weaker than the tenant default are `VALIDATION_FAILED`; naming no change is too. Overrides are
 * replaced as a whole. Changing the owner is audited with the command.
 */
export function updateProcedureMetadataCommand(deps: UpdateProcedureMetadataDeps = {}) {
  return defineCommand({
    name: 'updateProcedureMetadata',
    payload: UpdateProcedureMetadataPayload,
    result: UpdateProcedureMetadataResult,
    permission: 'procedure.own',
    readPermission: 'procedure.read',
    requireExpected: true,
    auditPayload: UpdateProcedureMetadataAudit,
    auditRefs: (payload) => ({ procedureId: payload.procedureId }),

    async resource(tx, { procedureId }, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { procedureId, ...fields } = payload;
      const tenantId = ctx.trusted.tenantId;
      const revision = lockedProcedureRevision(ctx, procedureId);
      const procedure = await readProcedure(ctx.tx, tenantId, procedureId);
      if (procedure === null)
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
      if (procedure.status === 'ARCHIVED') {
        throw new DomainRejection('PRECONDITION_FAILED', {
          fieldErrors: [fieldError(['payload', 'procedureId'], 'CUSTOM:PROCEDURE_ARCHIVED')],
          reason: 'PROCEDURE_ARCHIVED',
        });
      }
      const values: ProcedureChange = fields;
      if (Object.keys(values).length === 0) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload'], 'CUSTOM:NO_CHANGES')],
          reason: 'NO_CHANGES',
        });
      }
      await checkStrengthenOnly(deps.defaults, ctx.tx, ctx.trusted, fields.policyOverrides);

      const written = await writeProcedure(ctx.tx, tenantId, procedureId, {
        revision,
        values,
        now: ctx.now,
      });
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', {
          fieldErrors: [fieldError(['expected'], 'STALE')],
          reason: 'PROCEDURE_REVISION_STALE',
        });
      }
      const next = revision + 1;
      ctx.transition({
        aggregate: { type: PROCEDURE_AGGREGATE, id: procedureId },
        before: { state: procedure.status, revision },
        after: { state: procedure.status, revision: next },
        refs: { procedureId },
      });
      return {
        result: { procedureId, revision: next },
        revisions: { [`${PROCEDURE_AGGREGATE}:${procedureId}`]: next },
      };
    },
  });
}
