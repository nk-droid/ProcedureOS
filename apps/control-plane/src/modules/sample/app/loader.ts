import type {
  Clock,
  CommandEnvelope,
  IdGenerator,
  Instant,
  OutboxWriter,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { CommandBus, Database } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import { completeSampleProvisioning, retireSampleTenant } from '../../tenancy/index.js';
import { SAMPLE_ADMIN_ACCOUNT, personaOfSeedUser } from '../domain/personas.js';
import { SAMPLE_SOP_PAGE_ID } from '../fixtures/confluence.js';
import { SAMPLE_REQUESTS, findingIdOf } from '../fixtures/jira.js';
import { SAMPLE_CONTENT } from '../fixtures/sample-content.generated.js';
import {
  createState,
  finishLoading,
  latestAuditSeq,
  obligationOf,
  readState,
  runRevisions,
  stepOf,
  updateState,
} from '../infra/sample-repository.js';

/*
 * The sample workspace loader (judge path A1). It fills a fresh sample tenant through the real
 * command pipeline, each command sent as the persona the story names, so authorization,
 * separation of duties, audit and outbox all apply as for people: the sample administrator sets
 * roles up from the COMPACT_3 seed plan, the requester-author imports SOP-SQ-001 v1.0 and authors
 * procedure 1.0.0 (its own publish attempt is refused), the quality reviewer reviews it and the
 * control owner publishes it; a draft that skips the independent review is saved, and three runs
 * are left at the tour's points. Context comes from the fixture Jira only.
 */

export const PROCEDURE_KEY = 'manufacturing.scoped-supplier-qualification';
/** CAPA-88, the corrective action the effectiveness follow-up of the finished run names. */
export const SAMPLE_CAPA_LINK_ID = `cap_01KCN${'0'.repeat(15)}CAPA88`;

export type SampleLoaderDeps = {
  readonly db: Database;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** For provisioning's policy events (`seedTenantAuthorization`). */
  readonly outbox: OutboxWriter;
  /** The process's command bus, bound once composed. */
  readonly bus: () => Pick<CommandBus, 'dispatch'>;
  /** Runs `fn` as the request of `ctx`, so ports reading the request context see the persona. */
  readonly within: <T>(ctx: TrustedContext, fn: () => Promise<T>) => Promise<T>;
  /**
   * The IAM policy cache: the loader's next command acts on the roles it just granted, so it
   * evicts the sample tenant's policy itself rather than wait for `pos_policy_changed`.
   */
  readonly policies: { invalidate(tenantId: TenantId): void };
};

/** A step the loader could not take; carries codes only (no payload text). */
export class SampleLoadError extends Error {
  constructor(
    readonly step: string,
    readonly code: string,
    readonly reason?: string,
  ) {
    super(`sample load failed at ${step}: ${code}${reason === undefined ? '' : ` (${reason})`}`);
    this.name = 'SampleLoadError';
  }
}

type Result = Record<string, unknown>;
type Expected = { readonly expected: readonly Record<string, unknown>[] };

/** The context a person, or the internal administrator, has in the sample tenant. */
export function sampleContextFor(
  live: TrustedContext,
  sampleTenantId: TenantId,
  accountId: string,
): TrustedContext {
  if (live.principal.type !== 'USER') throw new Error('a sample workspace is loaded by a person');
  return {
    ...live,
    tenantId: sampleTenantId,
    workspace: 'SAMPLE',
    principal: { type: 'USER', accountId },
    operator: { accountId: live.principal.accountId },
    tokens: { user: true, app: true },
  };
}

/** A value as JSON carries it, without `undefined` members: payloads are hashed as JSON. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member !== undefined)
      .map(([key, member]) => [key, plain(member)]),
  );
}

function documentOf(pdl: string): unknown {
  const parsed = parsePdl(pdl);
  if (!parsed.ok) throw new SampleLoadError('parsePdl', 'PDL_INVALID');
  return plain(parsed.value);
}

export class SampleLoader {
  readonly #deps: SampleLoaderDeps;

  constructor(deps: SampleLoaderDeps) {
    this.#deps = deps;
  }

  /**
   * Fills the `LOADING` sample tenant `sampleTenantId` of the live tenant of `live`, then marks
   * the pointer `READY`; on any failure it is marked `FAILED` and the error rethrown.
   */
  async fill(live: TrustedContext, sampleTenantId: TenantId): Promise<void> {
    try {
      await new Fill(this.#deps, live, sampleTenantId).run();
      await this.#deps.db.withTenantTx(live, {}, (tx) =>
        finishLoading(tx, {
          tenantId: live.tenantId,
          sampleTenantId,
          status: 'READY',
          now: this.#deps.clock.now(),
        }),
      );
    } catch (error) {
      await this.#deps.db
        .withTenantTx(live, {}, (tx) =>
          finishLoading(tx, {
            tenantId: live.tenantId,
            sampleTenantId,
            status: 'FAILED',
            now: this.#deps.clock.now(),
          }),
        )
        .catch(() => undefined);
      throw error;
    }
  }

  /** Suspends a replaced sample tenant, in a transaction bound to it. */
  async retire(live: TrustedContext, retired: TenantId, supersededBy: TenantId): Promise<void> {
    const ctx = sampleContextFor(live, retired, SAMPLE_ADMIN_ACCOUNT);
    await this.#deps.db.withTenantTx(ctx, {}, (tx) =>
      retireSampleTenant(tx, { tenantId: retired, supersededBy, now: this.#deps.clock.now() }),
    );
  }
}

/** One loading run. */
class Fill {
  readonly #deps: SampleLoaderDeps;
  readonly #live: TrustedContext;
  readonly #tenantId: TenantId;
  #sent = 0;

  constructor(deps: SampleLoaderDeps, live: TrustedContext, tenantId: TenantId) {
    this.#deps = deps;
    this.#live = live;
    this.#tenantId = tenantId;
  }

  #as(accountId: string): TrustedContext {
    return sampleContextFor(this.#live, this.#tenantId, accountId);
  }

  async #send(accountId: string, command: string, payload: Result, extra: Partial<Expected> = {}) {
    this.#sent += 1;
    const ctx = this.#as(accountId);
    const envelope: CommandEnvelope = {
      command,
      schemaVersion: '1',
      commandId: this.#deps.ids.next('cor').slice(4),
      idempotencyKey: `sample-load:${this.#tenantId}:${String(this.#sent)}`,
      payload,
      ...(extra.expected === undefined ? {} : { expected: [...extra.expected] }),
    } as CommandEnvelope;
    return this.#deps.within(ctx, () => this.#deps.bus().dispatch(ctx, envelope));
  }

  async #must(
    accountId: string,
    command: string,
    payload: Result,
    extra: Partial<Expected> = {},
  ): Promise<Result> {
    const outcome = await this.#send(accountId, command, payload, extra);
    if (!outcome.ok) {
      throw new SampleLoadError(command, outcome.rejection.code, outcome.rejection.reason);
    }
    return (outcome.body as { readonly result?: Result }).result ?? {};
  }

  /** A command the story shows refused (its REJECTION row is part of the sample's audit). */
  async #refused(accountId: string, command: string, payload: Result): Promise<void> {
    const outcome = await this.#send(accountId, command, payload);
    if (outcome.ok) throw new SampleLoadError(command, 'UNEXPECTEDLY_ACCEPTED');
  }

  #read<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#deps.db.withReadTx(this.#as(SAMPLE_ADMIN_ACCOUNT), fn);
  }

  async #step(runId: string, nodeId: string) {
    const step = await this.#read((tx) => stepOf(tx, this.#tenantId, runId, nodeId));
    if (step === null) throw new SampleLoadError('stepOf', 'NOT_FOUND', nodeId);
    return step;
  }

  #revisions(runId: string) {
    return this.#read((tx) => runRevisions(tx, this.#tenantId, runId));
  }

  async run(): Promise<void> {
    const { db, clock, ids, outbox } = this.#deps;
    const admin = this.#as(SAMPLE_ADMIN_ACCOUNT);
    // The tenant: settings, template roles and policy v1, ACTIVE; then the sample's own state.
    await db.withTenantTx(admin, {}, async (tx) => {
      await completeSampleProvisioning(
        tx,
        { ids, outbox },
        {
          tenantId: this.#tenantId,
          environment: admin.environment,
          context: admin,
          now: clock.now(),
        },
      );
      await createState(tx, this.#tenantId);
    });
    await this.#must(SAMPLE_ADMIN_ACCOUNT, 'claimTenantAdministration', {});
    this.#deps.policies.invalidate(this.#tenantId);
    await this.#seed();
    // An administrator's issue-security check of the register projects, against the fixtures.
    await this.#must(SAMPLE_ADMIN_ACCOUNT, 'recordIssueSecurityAttestation', {});

    const author = personaOfSeedUser('U1').accountId;
    const reviewer = personaOfSeedUser('U2').accountId;
    const owner = personaOfSeedUser('U3').accountId;
    const imported = await this.#must(author, 'importSource', {
      source: { kind: 'CONFLUENCE_PAGE', pageId: SAMPLE_SOP_PAGE_ID },
    });
    const procedureId = String(
      (
        await this.#must(author, 'createProcedure', {
          key: PROCEDURE_KEY,
          name: 'Scoped supplier qualification',
        })
      )['procedureId'],
    );
    await this.#publish(procedureId, { author, reviewer, owner });
    // The draft that skips the independent quality review, saved for the compiler to refuse.
    const broken = await this.#must(author, 'createProcedureDraft', {
      procedureId,
      origin: 'MANUAL',
      document: documentOf(SAMPLE_CONTENT.brokenDraftPdl),
    });

    const [blocked, waiting, finished] = SAMPLE_REQUESTS;
    // (a) QR-101: started, its decision blocked while the containment obligations are open.
    await this.#start(blocked, author);
    // (b) QR-102: containment accepted; the independent quality review waits for its reviewer.
    const waitingRun = await this.#start(waiting, author);
    await this.#containment(waitingRun, waiting.site, { submitter: author, reviewer });
    // (c) QR-103: the whole flow, recorded QUALIFIED_WITH_RESTRICTIONS.
    const finishedRun = await this.#start(finished, author);
    await this.#containment(finishedRun, finished.site, { submitter: author, reviewer });
    await this.#finish(finishedRun, finished.site, { author, reviewer, owner });

    await db.withTenantTx(admin, {}, async (tx) => {
      const state = await readState(tx, this.#tenantId, { lock: true });
      if (state === null) throw new SampleLoadError('state', 'NOT_FOUND');
      await updateState(
        tx,
        this.#tenantId,
        state,
        {
          sourceId: String(imported['sourceId']),
          procedureId,
          brokenDraftId: String(broken['draftId']),
          tourFromSeq: await latestAuditSeq(tx, this.#tenantId),
        },
        clock.now(),
      );
    });
  }

  /** The COMPACT_3 seed plan, as `seed:demo` runs it, bound to the sample personas. */
  async #seed(): Promise<void> {
    const proposed = new Map<string, string>();
    for (const step of SAMPLE_CONTENT.seedSteps) {
      const payload: Result = { ...step.payload };
      const ref = payload['proposalRef'];
      if (typeof ref === 'string') {
        const mappingId = proposed.get(ref);
        if (mappingId === undefined) throw new SampleLoadError(step.id, 'PROPOSAL_MISSING');
        delete payload['proposalRef'];
        payload['mappingId'] = mappingId;
      }
      const result = await this.#must(step.actor, step.command, payload);
      this.#deps.policies.invalidate(this.#tenantId);
      const mappingId = result['mappingId'];
      if (step.command === 'proposeSubjectMapping' && typeof mappingId === 'string') {
        proposed.set(step.idempotencyKey, mappingId);
      }
    }
  }

  /** 1.0.0 authored, validated and submitted by the author, reviewed, published by the owner. */
  async #publish(
    procedureId: string,
    people: { readonly author: string; readonly reviewer: string; readonly owner: string },
  ): Promise<void> {
    const draft = await this.#must(people.author, 'createProcedureDraft', {
      procedureId,
      origin: 'MANUAL',
      document: documentOf(SAMPLE_CONTENT.procedurePdl),
    });
    const draftId = String(draft['draftId']);
    const validated = await this.#must(people.author, 'validateProcedure', {
      draftId,
      expectedDraftRevision: Number(draft['revision']),
    });
    if (validated['status'] !== 'SUCCEEDED') {
      throw new SampleLoadError('validateProcedure', 'COMPILE_FAILED');
    }
    const submitted = await this.#must(
      people.author,
      'submitProcedureForReview',
      {
        draftId,
        semver: '1.0.0',
        releaseNotes: 'First release (sample).',
        effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
        applicability: { kind: 'ALL_SCOPES' },
      },
      { expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }] },
    );
    const version = {
      versionId: submitted['versionId'],
      candidateHash: submitted['candidateHash'],
    };
    await this.#must(people.reviewer, 'recordProcedureReview', { ...version, outcome: 'APPROVE' });
    // The author cannot publish their own version: the refusal stays in the audit trail.
    await this.#refused(people.author, 'publishProcedureVersion', version);
    await this.#must(people.owner, 'publishProcedureVersion', version);
  }

  async #start(request: (typeof SAMPLE_REQUESTS)[number], requester: string): Promise<string> {
    const started = await this.#must(requester, 'startExecution', {
      procedureKey: PROCEDURE_KEY,
      inputs: scopeOf(request),
      linkedIssueRef: { issueId: request.issueId },
    });
    const runId = String(started['runId']);
    await this.#must(requester, 'linkExecutionToIssue', {
      runId,
      jiraIssueId: request.issueId,
      linkRole: 'ORIGIN_REQUEST',
    });
    return runId;
  }

  /** The submitter starts the evidence step and submits; the reviewer accepts; it completes. */
  async #evidence(
    runId: string,
    nodeId: string,
    obligationKey: string,
    contractRef: string,
    fields: Result,
    people: { readonly submitter: string; readonly reviewer: string },
  ): Promise<void> {
    const step = await this.#step(runId, nodeId);
    await this.#must(
      people.submitter,
      'startStep',
      { runId, stepId: step.id },
      { expected: [{ aggregate: 'step_execution', id: step.id, revision: step.revision }] },
    );
    const obligationId = await this.#read((tx) =>
      obligationOf(tx, this.#tenantId, runId, obligationKey),
    );
    if (obligationId === null) throw new SampleLoadError('obligationOf', 'NOT_FOUND');
    const submitted = await this.#must(people.submitter, 'submitEvidence', {
      runId,
      obligationId,
      stepId: step.id,
      expectedRevisions: await this.#revisions(runId),
      contractRef,
      content: { type: 'STRUCTURED_VALUE', fields },
    });
    await this.#must(people.reviewer, 'recordEvidenceAssessment', {
      evidenceId: submitted['evidenceId'],
      obligationId,
      expectedRevisions: await this.#revisions(runId),
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      statement: 'Checked against the source records for the scope (sample).',
    });
    const current = await this.#step(runId, nodeId);
    await this.#must(
      people.submitter,
      'completeStep',
      { runId, stepId: step.id, inputs: {} },
      { expected: [{ aggregate: 'step_execution', id: current.id, revision: current.revision }] },
    );
  }

  async #containment(
    runId: string,
    site: string,
    people: { readonly submitter: string; readonly reviewer: string },
  ): Promise<void> {
    await this.#evidence(
      runId,
      'collectContainment',
      'containment',
      'evidence:scoped-containment@1.0.0',
      {
        ...scopeFields(site),
        findingRefs: [`jira:issue:${findingIdOf(site)}`],
        containmentActions: 'Suspect lots quarantined; 100% sort at receiving for BRK-17 rev C.',
        suspectBatchIds: ['LOT-2026-1201'],
        quarantinedQuantity: '240',
        sortInspectionReportRef: 'confluence-page:163900',
        containmentEffectiveAt: dayBefore(this.#deps.clock.now()),
        containmentStatus: 'CONTAINED',
      },
      people,
    );
  }

  async #approve(runId: string, nodeId: string, accountId: string): Promise<void> {
    const step = await this.#step(runId, nodeId);
    await this.#must(accountId, 'decideApproval', {
      stepId: step.id,
      outcome: 'APPROVE',
      comment: 'Reviewed for the exact supplier site, plant, component and revision (sample).',
      expected: { stepRevision: step.revision, ...(await this.#revisions(runId)) },
    });
  }

  /** From the quality review to the restricted record, as the demo story runs it. */
  async #finish(
    runId: string,
    site: string,
    people: { readonly author: string; readonly reviewer: string; readonly owner: string },
  ): Promise<void> {
    await this.#approve(runId, 'qualityReview', people.reviewer);
    await this.#approve(runId, 'complianceReview', people.owner);
    await this.#approve(runId, 'approveRestrictedDisposition', people.owner);
    const document = (documentType: string) => ({
      documentType,
      issuer: 'Acme registry office',
      issueDate: '2026-01-15',
      expiryDate: '2027-12-31',
      documentRef: 'confluence-page:163901',
      appliesToSupplierId: 'SUP-ACME',
      appliesToSiteId: site,
    });
    await this.#evidence(
      runId,
      'collectSupplierIdentity',
      'supplierIdentity',
      'evidence:supplier-identity@1.0.0',
      {
        legalName: 'Acme Components GmbH',
        registrationId: 'HRB-204-ACME',
        appliesToSupplierId: 'SUP-ACME',
        appliesToSiteId: site,
        documents: ['REGISTRATION_CERTIFICATE', 'TAX_CERTIFICATE', 'BANK_VERIFICATION'].map(
          document,
        ),
      },
      { submitter: people.author, reviewer: people.owner },
    );
    await this.#approve(runId, 'financeApproval', people.reviewer);
    const step = await this.#step(runId, 'recordQualificationDecision');
    const revisions = await this.#revisions(runId);
    await this.#must(people.owner, 'recordQualificationDecision', {
      runId,
      stepId: step.id,
      expectedDecisionRevision: revisions.decisionRevision,
      expectedObligationRevision: revisions.obligationRevision,
      requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
      restrictionInputs: {
        namedQualityOwnerAccountId: people.reviewer,
        receivingInspectionPlanRef: 'RIP-BRK-17-C',
      },
      conditionFollowUps: [
        { obligationKey: 'effectivenessFollowUp', capaLinkId: SAMPLE_CAPA_LINK_ID },
      ],
      rationale: 'Pilot supply only while the open finding and CAPA-88 stay open (sample).',
    });
  }
}

const DAY_MS = 86_400_000;

/**
 * The day before the load, 08:00 UTC. The containment contract refuses evidence that is too old,
 * so a fixed date would make every sample load fail some weeks after it was written.
 */
export function dayBefore(now: Instant): Instant {
  const day = new Date(Date.parse(now) - DAY_MS).toISOString().slice(0, 10);
  return `${day}T08:00:00.000Z` as Instant;
}

function scopeFields(site: string) {
  return {
    supplierId: 'SUP-ACME',
    supplierSiteId: site,
    receivingPlantId: 'NS-PLANT-01',
    componentId: 'BRK-17',
    componentRevision: 'C',
  };
}

function scopeOf(request: (typeof SAMPLE_REQUESTS)[number]) {
  return {
    qualificationRequestKey: request.key,
    ...scopeFields(request.site),
    declaredCriticality: 'high',
  };
}
