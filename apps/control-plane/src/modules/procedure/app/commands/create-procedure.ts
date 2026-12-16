import {
  CreateProcedurePayload,
  CreateProcedureResult,
  PROCEDURE_AGGREGATE,
  ProcedureCreated,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type { CreateProcedureResult as Result } from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { insertProcedure } from '../../infra/procedure-repository.js';
import type { TenantPolicyDefaults } from '../../ports/tenant-defaults.js';
import { checkStrengthenOnly } from '../catalog.js';

export type CreateProcedureDeps = {
  /** The tenant defaults overrides may only strengthen; built-in defaults when absent. */
  readonly defaults?: TenantPolicyDefaults;
};

/** What the audit row keeps of a creation: identifiers and classifications, not titles or text. */
const CreateProcedureAudit = z.object({
  key: CreateProcedurePayload.shape.key,
  domain: CreateProcedurePayload.shape.domain,
  criticality: CreateProcedurePayload.shape.criticality,
  ownerAccountId: CreateProcedurePayload.shape.ownerAccountId,
  templateRef: CreateProcedurePayload.shape.templateRef,
  policyOverrides: CreateProcedurePayload.shape.policyOverrides,
});

/**
 * `createProcedure` (S09 design §4.1, T09-006; S09-DR-001, 003, 004): a procedure shell with a
 * tenant-unique, immutable key. `procedure.create` on the tenant, users only. The owner is the
 * caller unless named. Policy overrides weaker than the tenant default are `VALIDATION_FAILED`; a
 * key the tenant has is `VALIDATION_FAILED` (`CUSTOM:KEY_TAKEN`). Emits `ProcedureCreated`.
 */
export function createProcedureCommand(deps: CreateProcedureDeps = {}) {
  return defineCommand({
    name: 'createProcedure',
    payload: CreateProcedurePayload,
    result: CreateProcedureResult,
    permission: 'procedure.create',
    auditPayload: CreateProcedureAudit,
    auditRefs: (_payload, result) => ({ procedureId: result.procedureId }),

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new KernelInvariantError(
          'procedure.not_a_user',
          'a USER-only command ran for another type',
        );
      }
      await checkStrengthenOnly(deps.defaults, ctx.tx, trusted, payload.policyOverrides);

      const procedureId = ctx.ids.nextAt('prc', ctx.now);
      const inserted = await insertProcedure(ctx.tx, trusted.tenantId, {
        id: procedureId,
        key: payload.key,
        name: payload.name,
        description: payload.description ?? null,
        domain: payload.domain ?? null,
        processArea: payload.processArea ?? null,
        department: payload.department ?? null,
        criticality: payload.criticality ?? 'STANDARD',
        ownerAccountId: payload.ownerAccountId ?? trusted.principal.accountId,
        templateRef: payload.templateRef ?? null,
        policyOverrides: payload.policyOverrides ?? {},
        createdBy: evaluatedPrincipalOf(trusted.principal),
        now: ctx.now,
      });
      if (!inserted) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'key'], 'CUSTOM:KEY_TAKEN')],
          reason: 'PROCEDURE_KEY_TAKEN',
        });
      }
      ctx.emit({
        eventType: ProcedureCreated.type,
        schemaVersion: ProcedureCreated.schemaVersion,
        aggregate: { type: PROCEDURE_AGGREGATE, id: procedureId, revision: 1 },
        data: { procedureId, key: payload.key },
      });
      ctx.transition({
        aggregate: { type: PROCEDURE_AGGREGATE, id: procedureId },
        before: null,
        after: { state: 'ACTIVE', revision: 1 },
        refs: { procedureId },
      });
      return {
        result: { procedureId, key: payload.key, revision: 1 },
        revisions: { [`${PROCEDURE_AGGREGATE}:${procedureId}`]: 1 },
      };
    },
  });
}
