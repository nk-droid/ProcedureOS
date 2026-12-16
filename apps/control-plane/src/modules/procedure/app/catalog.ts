import { PROCEDURE_AGGREGATE } from '@procedureos/contracts';
import type { Instant, ProcedureView, ResourceRef } from '@procedureos/contracts';
import { formatInstant } from '@procedureos/contracts';
import { DomainRejection, fieldError, tableAggregateLock } from '@procedureos/kernel';
import type { HandlerContext, ResolvedResource } from '@procedureos/kernel';
import { weakenedPaths } from '../domain/review-policy.js';
import type { StoredProcedure } from '../infra/procedure-repository.js';
import type { PolicyDefaults, TenantPolicyDefaults } from '../ports/tenant-defaults.js';
import { BUILT_IN_POLICY_DEFAULTS } from '../domain/review-policy.js';
import type { ProcedurePolicyOverrides } from '@procedureos/contracts';
import type { Tx, TrustedContext } from '@procedureos/contracts';

/*
 * What the catalog commands and queries share (T09-006): the `procedure` lock, a procedure as an
 * authorization resource, its view, and the strengthen-only check.
 */

/** `updateProcedureMetadata` and `archiveProcedure` name the procedure in `expected`. */
export const PROCEDURE_LOCK = tableAggregateLock({
  aggregate: PROCEDURE_AGGREGATE,
  table: 'public.procedures',
});

/** Facts of the `PROCEDURE` resource kind: the owner is the one account that is `OWNED`. */
export function procedureResource(procedure: StoredProcedure, loadedAt: Instant): ResolvedResource {
  return {
    ref: { kind: 'PROCEDURE', id: procedure.id },
    facts: {
      kind: 'PROCEDURE',
      procedureId: procedure.id,
      ownerAccountIds: [procedure.ownerAccountId],
      loadedAt,
      loadedBy: 'procedure',
    },
  };
}

/**
 * The target of a catalog-wide read (`listProcedures`, `listProcedureTemplates`): no procedure in
 * particular, so only a grant that applies tenant-wide admits it; a role scoped to one procedure
 * does not.
 */
export const CATALOG_RESOURCE_ID = 'catalog';

export function catalogResource(loadedAt: Instant): ResolvedResource {
  const ref: ResourceRef = { kind: 'PROCEDURE', id: CATALOG_RESOURCE_ID };
  return {
    ref,
    facts: {
      kind: 'PROCEDURE',
      procedureId: CATALOG_RESOURCE_ID,
      ownerAccountIds: [],
      loadedAt,
      loadedBy: 'procedure',
    },
  };
}

export const procedureView = (procedure: StoredProcedure): ProcedureView => ({
  id: procedure.id as ProcedureView['id'],
  key: procedure.key,
  name: procedure.name,
  description: procedure.description,
  domain: procedure.domain,
  processArea: procedure.processArea,
  department: procedure.department,
  criticality: procedure.criticality,
  ownerAccountId: procedure.ownerAccountId,
  status: procedure.status,
  templateRef: procedure.templateRef,
  policyOverrides: procedure.policyOverrides,
  latestPublishedVersionId:
    procedure.latestPublishedVersionId as ProcedureView['latestPublishedVersionId'],
  latestPublishedSemver: procedure.latestPublishedSemver,
  createdBy: procedure.createdBy,
  createdAt: formatInstant(procedure.createdAt),
  updatedAt: formatInstant(procedure.updatedAt),
  revision: procedure.revision,
});

/** `VALIDATION_FAILED` for every override weaker than the tenant default (S09-DR-004). */
export async function checkStrengthenOnly(
  defaultsSource: TenantPolicyDefaults | undefined,
  tx: Tx,
  trusted: TrustedContext,
  overrides: ProcedurePolicyOverrides | undefined,
): Promise<void> {
  if (overrides === undefined) return;
  const defaults: PolicyDefaults =
    (await defaultsSource?.get(tx, trusted)) ?? BUILT_IN_POLICY_DEFAULTS;
  const weakened = weakenedPaths(defaults, overrides);
  if (weakened.length === 0) return;
  throw new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: weakened.map((path) =>
      fieldError(['payload', 'policyOverrides', ...path.split('.')], 'CUSTOM:POLICY_WEAKENED'),
    ),
    reason: 'POLICY_OVERRIDE_WEAKENS_DEFAULT',
  });
}

/** `CONFLICT_STALE_REVISION` unless `expected` named the procedure (S02-DR-020). */
export function lockedProcedureRevision(ctx: HandlerContext, procedureId: string): number {
  const locked = ctx.locked.get(`${PROCEDURE_AGGREGATE}:${procedureId}`);
  if (locked === undefined) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'PROCEDURE_NOT_EXPECTED',
    });
  }
  return locked.revision;
}
