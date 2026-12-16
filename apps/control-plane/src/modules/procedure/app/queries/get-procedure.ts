import { GetProcedureParams, ProcedureView } from '@procedureos/contracts';
import { DomainRejection, defineQuery, fieldError } from '@procedureos/kernel';
import { readProcedure, readProcedureByKey } from '../../infra/procedure-repository.js';
import { procedureResource, procedureView } from '../catalog.js';

/**
 * `getProcedure` (S09 design §4.3, T09-006): one procedure by ID or by key. `procedure.read` on
 * the procedure; unknown to the caller is `NOT_FOUND`.
 */
export function getProcedureQuery() {
  return defineQuery({
    name: 'getProcedure',
    params: GetProcedureParams,
    kind: 'GET',
    result: ProcedureView,
    permission: 'procedure.read',
    // A caller who may not read procedures learns nothing about whether one exists (IAM-009).
    readPermission: 'procedure.read',

    async resource(tx, params, ctx) {
      const procedure =
        params.procedureId !== undefined
          ? await readProcedure(tx, ctx.tenantId, params.procedureId)
          : params.key === undefined
            ? null
            : await readProcedureByKey(tx, ctx.tenantId, params.key);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler({ trusted, tx }, params) {
      const procedure =
        params.procedureId !== undefined
          ? await readProcedure(tx, trusted.tenantId, params.procedureId)
          : params.key === undefined
            ? null
            : await readProcedureByKey(tx, trusted.tenantId, params.key);
      if (procedure === null) {
        throw new DomainRejection('NOT_FOUND', {
          fieldErrors: [fieldError(['params'], 'REQUIRED')],
          reason: 'PROCEDURE_NOT_FOUND',
        });
      }
      return procedureView(procedure);
    },
  });
}
