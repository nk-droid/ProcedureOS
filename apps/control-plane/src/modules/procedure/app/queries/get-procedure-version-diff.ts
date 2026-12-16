import { GetProcedureVersionDiffParams, ProcedureVersionDiffView } from '@procedureos/contracts';
import type { ProcedureVersionReader } from '@procedureos/contracts';
import { DomainRejection, defineQuery, fieldError } from '@procedureos/kernel';
import { readProcedure } from '../../infra/procedure-repository.js';
import { readVersion } from '../../infra/version-repository.js';
import type { SemanticDiffPort } from '../../ports/compiler.js';
import { procedureResource } from '../catalog.js';
import { notFoundProcedure } from './procedure-not-found.js';

export type ProcedureVersionDiffDeps = {
  /** IF-25: the stored IR of a published version. Without it the query is unavailable. */
  readonly versions?: Pick<ProcedureVersionReader, 'getArtifact'>;
  /** IF-22 (S06): the semantic diff of two stored IRs. */
  readonly diff?: SemanticDiffPort;
};

/** States a version holds an artifact in; a candidate or draft has none to compare. */
const PUBLISHED_STATES: ReadonlySet<string> = new Set([
  'PUBLISHED',
  'SUPERSEDED',
  'SUSPENDED',
  'RETIRED',
]);

/**
 * `getProcedureVersionDiff` (S09 design §4.3, IF-22): the semantic diff of two published versions
 * of one procedure, for the "what changed" view. The stored IRs come through
 * `ProcedureVersionReader.getArtifact` and are compared by S06's diff, which checks their hashes
 * and refuses IRs of different procedures or IR majors. `procedure.read` on the procedure; a
 * version that is not the procedure's is `NOT_FOUND`, one without an artifact is a validation error.
 */
export function getProcedureVersionDiffQuery(deps: ProcedureVersionDiffDeps = {}) {
  return defineQuery({
    name: 'getProcedureVersionDiff',
    params: GetProcedureVersionDiffParams,
    kind: 'GET',
    result: ProcedureVersionDiffView,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    async resource(tx, params, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, params.procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler({ trusted, tx }, params) {
      if (deps.versions === undefined || deps.diff === undefined) {
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'VERSION_DIFF_UNAVAILABLE' });
      }
      const procedure = await readProcedure(tx, trusted.tenantId, params.procedureId);
      if (procedure === null) throw notFoundProcedure();
      const sides = [] as { irHash: string; ir: unknown }[];
      for (const [field, id] of [
        ['fromVersionId', params.fromVersionId],
        ['toVersionId', params.toVersionId],
      ] as const) {
        const version = await readVersion(tx, trusted.tenantId, id);
        if (version?.procedureId !== params.procedureId) {
          throw new DomainRejection('NOT_FOUND', { reason: 'VERSION_NOT_FOUND' });
        }
        if (!PUBLISHED_STATES.has(version.state)) {
          throw new DomainRejection('VALIDATION_FAILED', {
            fieldErrors: [fieldError(['params', field], 'CUSTOM:VERSION_NOT_PUBLISHED')],
            reason: 'VERSION_NOT_PUBLISHED',
          });
        }
        const artifact = await deps.versions.getArtifact(tx, trusted, id);
        sides.push({ irHash: version.irHash, ir: artifact.ir });
      }
      const [from, to] = sides;
      if (from === undefined || to === undefined) throw new Error('two versions expected');
      return ProcedureVersionDiffView.parse(await deps.diff.diff(trusted, from, to));
    },
  });
}
