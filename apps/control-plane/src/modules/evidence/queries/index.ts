import { EVIDENCE_QUERIES, formatInstant } from '@procedureos/contracts';
import type {
  EvidenceContractDefinitionV1,
  EvidenceCurrentItem,
  EvidenceFormField,
  Instant,
  PrefixedId,
  RequiredEvidenceItem,
  TenantId,
  Tx,
  TrustedContext,
} from '@procedureos/contracts';
import { DomainRejection, defineQuery } from '@procedureos/kernel';
import type { ResolvedResource } from '@procedureos/kernel';
import { evaluateGate, scopeHashOf } from '../domain/gate.js';
import type {
  EvidenceAuthorization,
  EvidenceContractSource,
  EvidenceRunReader,
  EvidenceRunView,
} from '../ports/index.js';
import type { EvidenceRepository } from '../repo/evidence.repo.js';
import { accountIdOf, submitterOf } from '../commands/support.js';
import { toAssessmentView, toContent, toCurrentItem, toVersionView } from './views.js';

export type EvidenceQueryDeps = {
  readonly repo: EvidenceRepository;
  readonly runs: EvidenceRunReader;
  /**
   * The pinned version's contracts, read when one is not registered yet. A contract registers on
   * its first submission, so without this the first submitter would see no form to submit with.
   */
  readonly contracts?: EvidenceContractSource;
  /** Who holds a contract's reviewer role; without it every reader is told they may assess. */
  readonly authorization?: EvidenceAuthorization;
  /** Read time for freshness; defaults to the process clock. */
  readonly now?: () => Instant;
};

const notFound = (reason: string) => new DomainRejection('NOT_FOUND', { reason });

/** S8 for a run (S10-DR-101): an invisible run and a missing one look the same. */
const runResource =
  (deps: Pick<EvidenceQueryDeps, 'runs'>) =>
  async (
    tx: Tx,
    params: { readonly runId: string },
    ctx: TrustedContext,
  ): Promise<ResolvedResource | null> => {
    const runId = params.runId as PrefixedId<'run'>;
    const facts = await deps.runs.authzFacts(tx, ctx, { kind: 'EXECUTION', runId });
    return facts === null ? null : { ref: { kind: 'EXECUTION', id: runId }, facts };
  };

/**
 * The contract the run's pinned version declares, read without registering it (a query writes
 * nothing). One that cannot be read reads as unregistered: its gate stays closed.
 */
async function pinnedContract(
  deps: Pick<EvidenceQueryDeps, 'contracts'>,
  tx: Tx,
  tenantId: TenantId,
  run: EvidenceRunView,
  ref: string,
): Promise<EvidenceContractDefinitionV1 | null> {
  if (deps.contracts === undefined) return null;
  try {
    return await deps.contracts.load(tx, tenantId, run.procedureVersionId, ref);
  } catch (error) {
    if (error instanceof DomainRejection) return null;
    throw error;
  }
}

const reviewerRoleOf = (def: EvidenceContractDefinitionV1 | null): string | undefined =>
  def?.verification.reviewerAuthority?.roleBinding.replace(/^role-mapping:/, '');

/**
 * Whether the reader could assess the pending evidence: they hold the contract's reviewer role and
 * are independent of it, the rules `recordEvidenceAssessment` enforces. Advice only; the command
 * decides again.
 */
async function mayAssess(
  deps: Pick<EvidenceQueryDeps, 'authorization'>,
  tx: Tx,
  trusted: TrustedContext,
  def: EvidenceContractDefinitionV1 | null,
  submitters: readonly (string | null)[],
  requester: string | null,
  at: Instant,
): Promise<boolean> {
  if (deps.authorization === undefined) return true;
  const authority = def?.verification.reviewerAuthority;
  const roleKey = reviewerRoleOf(def);
  const account = accountIdOf(trusted);
  if (authority === undefined || roleKey === undefined || account === null) return false;
  if (authority.independence === 'NOT_SUBMITTER_NOT_REQUESTER' && account === requester)
    return false;
  if (submitters.every((submitter) => submitter === account)) return false;
  return deps.authorization.hasRoleMapping(trusted, account, roleKey, at, tx);
}

function nextAction(
  item: EvidenceCurrentItem[],
  satisfied: boolean,
  status: string,
  def: EvidenceContractDefinitionV1 | null,
  assessPermitted: boolean,
): RequiredEvidenceItem['nextAction'] {
  const roleKey = reviewerRoleOf(def);
  const roleField = roleKey === undefined ? {} : { roleKey };
  if (satisfied) return { kind: 'NONE', permitted: true };
  if (status === 'REQUIRES_REVIEW')
    return { kind: 'WAIT_FOR_REVIEW', permitted: true, ...roleField };
  if (item.some((i) => i.acceptance === 'PENDING')) {
    return { kind: 'ASSESS', permitted: assessPermitted, ...roleField };
  }
  return { kind: item.length === 0 ? 'SUBMIT' : 'REPLACE', permitted: true };
}

const DATE_ONLY = '^\\d{4}-\\d{2}-\\d{2}$';
const LONG_TEXT = 500;

/**
 * The contract's fields as a form needs them, with what the server knows as defaults: scope-bound
 * fields from the run's scope dimensions, and the finding references from the run's context.
 */
function formFields(
  def: EvidenceContractDefinitionV1,
  run: EvidenceRunView,
  shapes: Readonly<Record<string, 'list' | 'objectList' | 'object'>> | null,
): EvidenceFormField[] {
  const scopeOf = new Map<string, string>();
  for (const d of def.scopeBinding.dimensions) {
    if (d.claimFrom.startsWith('fields.'))
      scopeOf.set(d.claimFrom.slice('fields.'.length), d.dimension);
  }
  const findings = run.sourceFindingIds ?? [];
  return Object.entries(def.fields).map(([name, spec]): EvidenceFormField => {
    const base = { name, required: spec.required };
    const dimension = scopeOf.get(name);
    const scoped = dimension === undefined ? undefined : run.scopeDimensions[dimension];
    if (dimension !== undefined && scoped !== undefined && spec.type === 'string') {
      return {
        ...base,
        valueType: 'string',
        default: scoped,
        defaultSource: 'SCOPE',
        scopeDimension: dimension,
      };
    }
    switch (spec.type) {
      case 'string':
        return {
          ...base,
          valueType:
            spec.pattern === DATE_ONLY
              ? 'date'
              : (spec.maxLength ?? 0) >= LONG_TEXT
                ? 'text'
                : 'string',
          ...(spec.maxLength === undefined ? {} : { maxLength: spec.maxLength }),
        };
      case 'datetime_utc':
        return { ...base, valueType: 'datetime' };
      case 'integer':
      case 'decimal':
      case 'boolean':
        return { ...base, valueType: spec.type };
      case 'enum':
        return { ...base, valueType: 'enum', options: [...(spec.values ?? [])] };
      case 'json': {
        const shape = shapes?.[name] ?? 'json';
        // The run's source findings belong to the field the contract checks them against.
        return name === 'findingRefs' && shape === 'list' && findings.length > 0
          ? { ...base, valueType: 'list', default: [...findings], defaultSource: 'FINDINGS' }
          : { ...base, valueType: shape };
      }
      case 'duration':
        return { ...base, valueType: 'string' };
    }
  });
}

function requiredItem(
  run: EvidenceRunView,
  def: EvidenceContractDefinitionV1 | null,
  contractRef: string,
  heads: Awaited<ReturnType<EvidenceRepository['gateHeads']>>,
  current: EvidenceCurrentItem[],
  atMs: number,
  shapes: Readonly<Record<string, 'list' | 'objectList' | 'object'>> | null,
  assessPermitted: boolean,
): RequiredEvidenceItem {
  const o = run.obligation;
  const verdict = evaluateGate(
    heads,
    def,
    { evidenceContractRef: contractRef, scopeHash: scopeHashOf(o.scope), status: o.status },
    atMs,
  );
  const blockReason =
    verdict.blockReason === 'EVIDENCE_MISSING' || verdict.blockReason === 'EVIDENCE_NOT_ACCEPTED'
      ? verdict.blockReason
      : verdict.blockReason === undefined
        ? undefined
        : 'EVIDENCE_NOT_ACCEPTED';
  return {
    obligationId: o.obligationId,
    obligationKey: o.obligationKey,
    lifecycle: o.lifecycle,
    stepIds: [...o.stepIds],
    status: o.status as 'ACTIVE' | 'REQUIRES_REVIEW',
    contract: {
      ref: contractRef,
      title: def?.title ?? contractRef,
      acceptedTypes: def?.acceptedTypes ?? [],
      acceptableMethods: def?.verification.acceptableMethods ?? [],
      ...(def?.verification.reviewerAuthority === undefined
        ? {}
        : {
            reviewerRole: {
              roleKey: def.verification.reviewerAuthority.roleBinding.replace(/^role-mapping:/, ''),
            },
          }),
      ...(def === null ? {} : { fields: formFields(def, run, shapes) }),
    },
    current,
    gate: {
      satisfied: verdict.satisfied,
      ...(blockReason === undefined ? {} : { blockReason }),
      reasonCodes: [...verdict.reasonCodes] as RequiredEvidenceItem['gate']['reasonCodes'],
    },
    nextAction: nextAction(current, verdict.satisfied, o.status, def, assessPermitted),
  };
}

/**
 * `getRequiredEvidence` (T12-019): the open evidence-bound obligations the run's current decision
 * activates, each with its contract, current evidence and the gate verdict. Obligations of an
 * inapplicable branch are never listed (S12-AC-037).
 */
export function getRequiredEvidenceQuery(deps: EvidenceQueryDeps) {
  const SPEC = EVIDENCE_QUERIES.getRequiredEvidence;
  return defineQuery({
    name: 'getRequiredEvidence',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ tx, trusted }, params) {
      const listed = await deps.runs.listObligations(tx, trusted.tenantId, params.runId);
      if (listed === null) throw notFound('RUN_NOT_FOUND');
      const at = (deps.now ?? (() => formatInstant(new Date())))();
      const atMs = Date.parse(at);
      const open = listed.open.filter(
        (r) => params.stepId === undefined || r.obligation.stepIds.includes(params.stepId),
      );
      const required: RequiredEvidenceItem[] = [];
      for (const run of open) {
        const ref = run.obligation.evidenceContractRef;
        if (ref === undefined) continue;
        const stored = await deps.repo.findContract(tx, trusted.tenantId, ref);
        const def =
          stored?.definition ?? (await pinnedContract(deps, tx, trusted.tenantId, run, ref));
        const heads = await deps.repo.gateHeads(tx, trusted.tenantId, run.obligation.obligationId);
        const rows = await deps.repo.listViews(
          tx,
          trusted.tenantId,
          params.runId,
          { obligationKey: run.obligation.obligationKey },
          null,
          200,
        );
        const headIds = new Set(heads.map((h) => h.record.id));
        const standing = rows.filter(
          (r) => headIds.has(r.record.id) && r.record.record_kind !== 'WITHDRAWAL',
        );
        const current = standing.map((r) => toCurrentItem(r.record, r.assessment));
        const pending = standing.filter((_, index) => current[index]?.acceptance === 'PENDING');
        const assessPermitted =
          pending.length > 0 &&
          (await mayAssess(
            deps,
            tx,
            trusted,
            def,
            pending.map((r) => submitterOf(r.record)),
            run.requesterAccountId,
            at,
          ));
        const shapes =
          def === null || deps.contracts?.shapes === undefined
            ? null
            : await deps.contracts
                .shapes(tx, trusted.tenantId, run.procedureVersionId, ref)
                .catch((error: unknown) => {
                  if (error instanceof DomainRejection) return null;
                  throw error;
                });
        required.push(requiredItem(run, def, ref, heads, current, atMs, shapes, assessPermitted));
      }
      return {
        runRevision: listed.executionRevision,
        obligationRevision: listed.obligationRevision,
        required,
        resolved: [...listed.resolved],
      };
    },
  });
}

/**
 * `getEvidence`: every version of a lineage with its assessment history; asked by `evidenceId`,
 * also what that version says, for anyone who may read the run.
 */
export function getEvidenceQuery(deps: EvidenceQueryDeps) {
  const SPEC = EVIDENCE_QUERIES.getEvidence;
  return defineQuery({
    name: 'getEvidence',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    // Evidence is read through its run: the run must be one the caller may see (S8/S9).
    async resource(tx, params, ctx) {
      const first =
        params.evidenceId === undefined
          ? (await deps.repo.lineageVersions(tx, ctx.tenantId, params.lineageId ?? ''))[0]
          : await deps.repo.findRecord(tx, ctx.tenantId, params.evidenceId);
      if (first === undefined || first === null) return null;
      const runId = first.run_id as PrefixedId<'run'>;
      const facts = await deps.runs.authzFacts(tx, ctx, { kind: 'EXECUTION', runId });
      return facts === null ? null : { ref: { kind: 'EXECUTION', id: runId }, facts };
    },
    async handler({ tx, trusted }, params) {
      let lineageId: string | undefined = params.lineageId;
      if (params.evidenceId !== undefined) {
        const rec = await deps.repo.findRecord(tx, trusted.tenantId, params.evidenceId);
        if (rec === null) throw notFound('EVIDENCE_NOT_FOUND');
        lineageId = rec.lineage_id;
      }
      const versions = await deps.repo.lineageVersions(tx, trusted.tenantId, lineageId ?? '');
      if (versions.length === 0) throw notFound('EVIDENCE_NOT_FOUND');
      const all = await deps.repo.assessmentsForEvidence(
        tx,
        trusted.tenantId,
        versions.map((v) => v.id),
      );
      const asked = versions.find((v) => v.id === params.evidenceId);
      const latest = new Map<string, (typeof all)[number]>();
      for (const a of all) latest.set(a.evidence_id, a); // ids ascend, so the last is the latest
      return {
        versions: versions.flatMap((v) => {
          const a = latest.get(v.id);
          return a === undefined ? [] : [toVersionView(v, a)];
        }),
        assessments: all.map(toAssessmentView),
        ...(asked === undefined ? {} : { content: toContent(asked, all) }),
      };
    },
  });
}

/** `listEvidence`: a run's evidence versions in submission order, filtered by checks of the latest assessment. */
export function listEvidenceQuery(deps: EvidenceQueryDeps) {
  const SPEC = EVIDENCE_QUERIES.listEvidence;
  return defineQuery({
    name: 'listEvidence',
    params: SPEC.params,
    kind: 'LIST',
    result: SPEC.result,
    permission: SPEC.permission,
    readPermission: SPEC.permission,
    resource: runResource(deps),
    sort: { keys: ['submittedAt'], direction: 'asc' },
    cursorKey: (item) => [item.submittedAt, item.evidenceId as string],
    async handler({ tx, trusted }, params, page) {
      const after =
        page.after === null ? null : ([String(page.after[0]), String(page.after[1])] as const);
      const { runId, ...filter } = params;
      const rows = await deps.repo.listViews(
        tx,
        trusted.tenantId,
        runId,
        filter,
        after,
        page.fetch,
      );
      return rows.map((r) => toVersionView(r.record, r.assessment));
    },
  });
}

export function evidenceQueries(deps: EvidenceQueryDeps) {
  return [getRequiredEvidenceQuery(deps), getEvidenceQuery(deps), listEvidenceQuery(deps)] as const;
}
