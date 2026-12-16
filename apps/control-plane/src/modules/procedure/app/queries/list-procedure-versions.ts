import {
  ListProcedureVersionsParams,
  ListProcedureVersionsResult,
  formatInstant,
} from '@procedureos/contracts';
import type { ProcedureVersionItem } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { readProcedure } from '../../infra/procedure-repository.js';
import { listVersionsOf } from '../../infra/version-list-repository.js';
import type { ListedVersion } from '../../infra/version-list-repository.js';
import { procedureResource } from '../catalog.js';
import { notFoundProcedure } from './procedure-not-found.js';

const PRINCIPAL_PREFIX = /^(user|agent):/;

export const versionItem = (v: ListedVersion): ProcedureVersionItem => ({
  versionId: v.id as ProcedureVersionItem['versionId'],
  semver: v.semver,
  state: v.state as ProcedureVersionItem['state'],
  candidateHash: v.candidateHash,
  ...(v.artifactHash === null ? {} : { artifactHash: v.artifactHash }),
  irHash: v.irHash,
  authorAccountId: v.submittedBy.replace(PRINCIPAL_PREFIX, ''),
  ...(v.releaseNotes === '' ? {} : { releaseNotes: v.releaseNotes }),
  createdAt: formatInstant(v.submittedAt),
  ...(v.effectiveFrom === null ? {} : { effectiveFrom: formatInstant(v.effectiveFrom) }),
  ...(v.publishedAt === null ? {} : { publishedAt: formatInstant(v.publishedAt) }),
  ...(v.publishedBy === null ? {} : { publishedBy: v.publishedBy.replace(PRINCIPAL_PREFIX, '') }),
  ...(v.state === 'DRAFT'
    ? {
        draftId: v.draftId as ProcedureVersionItem['draftId'],
        draftRevision: v.draftRevision,
      }
    : {}),
  compilationId: v.compilationId as ProcedureVersionItem['compilationId'],
  approvals: { counted: v.countedApprovals, required: v.minApprovals },
});

/**
 * `listProcedureVersions` (S09 design §4.3): the versions of one procedure, newest first, with
 * lifecycle state, hashes, publication and the counted approvals. `procedure.read` on the
 * procedure; unknown to the caller is `NOT_FOUND`.
 */
export function listProcedureVersionsQuery() {
  return defineQuery({
    name: 'listProcedureVersions',
    params: ListProcedureVersionsParams,
    kind: 'GET',
    result: ListProcedureVersionsResult,
    permission: 'procedure.read',
    readPermission: 'procedure.read',

    async resource(tx, params, ctx) {
      const procedure = await readProcedure(tx, ctx.tenantId, params.procedureId);
      return procedure === null ? null : procedureResource(procedure, ctx.receivedAt);
    },

    async handler({ trusted, tx }, params) {
      const procedure = await readProcedure(tx, trusted.tenantId, params.procedureId);
      if (procedure === null) throw notFoundProcedure();
      const versions = await listVersionsOf(tx, trusted.tenantId, params.procedureId);
      return { items: versions.map(versionItem) };
    },
  });
}
