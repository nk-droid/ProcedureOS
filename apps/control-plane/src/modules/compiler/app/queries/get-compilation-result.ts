import {
  COMPILER_DIAGNOSTICS_PAGE,
  CompilationResultView,
  GetCompilationResultParams,
} from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import { readCompilation } from '../../infra/compilation-results.js';
import { compilerCatalogResource, summaryOf } from '../views.js';

/**
 * `getCompilationResult` (S06 design §4.9; T06-036): one stored compilation, with its first
 * diagnostics and its IR on request. Absent in the tenant is `NOT_FOUND`.
 */
export function getCompilationResultQuery() {
  return defineQuery({
    name: 'getCompilationResult',
    params: GetCompilationResultParams,
    kind: 'GET',
    result: CompilationResultView,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    resource(_tx, _params, ctx) {
      return Promise.resolve(compilerCatalogResource(ctx.receivedAt));
    },

    async handler({ trusted, tx }, params) {
      const found = await readCompilation(tx, trusted.tenantId, params.compilationId);
      if (found === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'COMPILATION_NOT_FOUND' });
      }
      const include = new Set(params.include ?? []);
      return {
        ...summaryOf(found, false),
        ...(include.has('diagnostics')
          ? { diagnostics: found.diagnostics.slice(0, COMPILER_DIAGNOSTICS_PAGE) }
          : {}),
        ...(include.has('ir') && found.ir !== null ? { ir: found.ir } : {}),
        diagnosticsTotal: found.diagnosticsTotal,
        diagnosticsTruncated: found.diagnosticsTruncated,
      };
    },
  });
}
