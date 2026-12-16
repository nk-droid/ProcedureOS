import { GetQualificationStatusParams, QualificationStatusView } from '@procedureos/contracts';
import type {
  ExecutionFacts,
  QualificationSubjectKind,
  QualificationPrincipalRef,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import { recordOfRun, restrictionsFor, scopeFor } from '../../infra/status-repository.js';
import type { StatusScope } from '../../infra/status-repository.js';

export type QualificationQueryDeps = {
  /** S10's run facts, so a participant-scoped `qualification.read` grant is judged on the run. */
  readonly runs?:
    | {
        executionFacts(tx: Tx, tenantId: TenantId, runId: string): Promise<ExecutionFacts | null>;
      }
    | undefined;
};

type CurrentView = NonNullable<QualificationStatusView['current']>;
type RestrictionKind = CurrentView['restrictions'][number]['kind'];
type ExternalStatus = NonNullable<QualificationStatusView['authority']>['externalStatus'];
type Disposition = CurrentView['disposition'];
type BreachPolicy = CurrentView['conditions'][number]['breachPolicy'];

const DAY_MS = 86_400_000;
const notFound = () => new DomainRejection('NOT_FOUND', { reason: 'QUALIFICATION_NOT_FOUND' });

const ownerOf = (principal: QualificationPrincipalRef) =>
  principal.type === 'USER'
    ? { type: 'USER' as const, id: principal.accountId }
    : { type: 'SYSTEM_JOB' as const, id: principal.jobKey };

/** Supplier / site / plant / subject and revision, in the order a reader looks for them. */
export function scopeLabel(scope: StatusScope): string {
  const subject =
    scope.subjectId === null
      ? null
      : `${scope.subjectId}${scope.subjectRevision === null ? '' : ` rev ${scope.subjectRevision}`}`;
  return [scope.supplierLegalEntityId, scope.supplierSiteId, scope.receivingPlantId, subject]
    .filter((part): part is string => part !== null)
    .join(' / ');
}

/**
 * `getQualificationStatus` by run (S13 design §4.2, thin for R1): the run's record with the scope
 * it applies to, validity (and `EXPIRED` once past), restrictions, conditions with owner and due
 * date, and the authority label the record carries. `qualification.read`; a run with neither a
 * record nor a resolved scope in the caller's tenant is `NOT_FOUND`.
 */
export function getQualificationStatusQuery(deps: QualificationQueryDeps = {}) {
  return defineQuery({
    name: 'getQualificationStatus',
    params: GetQualificationStatusParams,
    kind: 'GET',
    result: QualificationStatusView,
    permission: 'qualification.read',
    // A caller without `qualification.read` learns nothing, not even that the run exists.
    readPermission: 'qualification.read',

    async resource(tx, params, ctx) {
      const record = await recordOfRun(tx, ctx.tenantId, params.runId);
      const scope =
        record === null
          ? await scopeFor(tx, ctx.tenantId, { runId: params.runId })
          : await scopeFor(tx, ctx.tenantId, { scopeId: record.scopeId });
      if (scope === null) return null;
      const execution = await deps.runs?.executionFacts(tx, ctx.tenantId, params.runId);
      return {
        ref: { kind: 'QUALIFICATION_SCOPE', id: scope.id },
        facts: {
          kind: 'QUALIFICATION_SCOPE',
          id: scope.id,
          ...(execution === null || execution === undefined ? {} : { execution }),
          loadedAt: ctx.receivedAt,
          loadedBy: 'qualification',
        },
      };
    },

    async handler({ trusted, tx, now }, params) {
      const record = await recordOfRun(tx, trusted.tenantId, params.runId);
      const scope =
        record === null
          ? await scopeFor(tx, trusted.tenantId, { runId: params.runId })
          : await scopeFor(tx, trusted.tenantId, { scopeId: record.scopeId });
      if (scope === null) throw notFound();
      const view = {
        asOf: now,
        dataOrigin: scope.dataOrigin as 'LIVE' | 'SYNTHETIC' | 'SANDBOX',
        scope: {
          scopeVersionId: scope.id,
          scopeHash: scope.scopeHash,
          label: scopeLabel(scope),
          supplier: scope.supplierLegalEntityId,
          supplierSite: scope.supplierSiteId,
          receivingPlant: scope.receivingPlantId,
          subject: {
            kind: scope.subjectKind as QualificationSubjectKind,
            id: scope.subjectId,
            revision: scope.subjectRevision,
          },
        },
      };
      if (record === null) {
        return { ...view, current: null, pendingReason: 'NO_RECORD' as const, authority: null };
      }
      const restrictions = await restrictionsFor(tx, trusted.tenantId, record.id);
      const expired =
        record.validUntil !== null && Date.parse(record.validUntil) <= Date.parse(now);
      const label = record.authority.boundaryLabel;
      return {
        ...view,
        current: {
          recordId: record.id as `qlr_${string}`,
          disposition: record.disposition as Disposition,
          effectiveDisposition: expired
            ? ('EXPIRED' as const)
            : (record.disposition as Disposition),
          isCurrent: record.isCurrent,
          issuedAt: record.issuedAt,
          effectiveFrom: record.effectiveFrom,
          validUntil: record.validUntil,
          effectiveUntil: record.effectiveUntil,
          daysRemaining:
            record.validUntil === null
              ? null
              : Math.floor((Date.parse(record.validUntil) - Date.parse(now)) / DAY_MS),
          restrictions: restrictions.map((r) => ({
            restrictionId: r.id,
            kind: r.kind as RestrictionKind,
            parameters: r.parameters,
            status: r.status,
            validUntil: r.validUntil,
            owner: ownerOf(r.owner),
          })),
          conditions: restrictions
            .filter((r) => r.isCondition && r.dueAt !== null && r.breachPolicy !== null)
            .map((r) => ({
              restrictionId: r.id,
              kind: r.kind as RestrictionKind,
              ...(r.conditionObligationId === null
                ? {}
                : { obligationId: r.conditionObligationId as `obl_${string}` }),
              owner: ownerOf(r.owner),
              dueAt: r.dueAt as NonNullable<typeof r.dueAt>,
              breachPolicy: r.breachPolicy as BreachPolicy,
              status: r.status,
            })),
          procedureVersionId: record.procedureVersionId as `pv_${string}`,
          runId: record.runId as `run_${string}`,
          decisionId: record.decisionId as `dec_${string}`,
          decidedBy: ownerOf(record.decidedBy),
        },
        authority: {
          mode: record.authorityMode,
          boundaryLabel: typeof label === 'string' ? label : record.authorityMode,
          externalStatus: record.externalStatus as ExternalStatus,
          lastConfirmedAt: record.externalLastConfirmedAt,
        },
      };
    },
  });
}
