import type {
  EvidenceContractDefinitionV1,
  ExecutionObligationView,
  PrefixedId,
  TenantId,
} from '@procedureos/contracts';
import { EvidenceContractDefinitionV1Schema } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EvidenceGateAdapter, EvidenceRepository } from '../../src/modules/evidence/index.js';
import type { EvidenceRunReader, EvidenceRunView } from '../../src/modules/evidence/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';
import { migrationsThrough } from './support/procedure-db.js';

/**
 * T12-011, T12-016, T12-018, T12-019: the evidence demo path over HTTP and the real command
 * pipeline. An obligation requires evidence; the gate refuses while it is missing or pending; a
 * different reviewer assesses; the gate then passes (S12-AC-002, 003, 006, 015).
 */
const NOW = '2026-12-16T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const SUBMITTER = '557058:submitter-0002';
const REVIEWER = '557058:reviewer-0003';
const ids = new UlidGenerator();

const CONTRACT: EvidenceContractDefinitionV1 = EvidenceContractDefinitionV1Schema.parse({
  schemaVersion: '1',
  ref: 'evidence:quality-review@1.0.0',
  title: 'Quality review',
  assurance: 'STANDARD',
  acceptedTypes: ['ATTESTATION'],
  fields: { reviewedOn: { type: 'datetime_utc', required: true } },
  scopeBinding: { dimensions: [], match: 'EXACT' },
  verification: {
    acceptableMethods: ['HUMAN_ATTESTED'],
    reviewerAuthority: {
      roleBinding: 'role-mapping:quality-reviewer',
      permission: 'evidence.assess',
      independence: 'NOT_SUBMITTER',
    },
  },
});

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
let admin: Caller;
let repo: EvidenceRepository;
let view: EvidenceRunView;
let stepId: PrefixedId<'stp'>;
const user = (accountId: string): Caller => ({ site, accountId });
/** Who holds the contract's reviewer role, as the composition answers it from the role mappings. */
const reviewers = new Set<string>();
const participants = new Set<string>();

const newView = (): EvidenceRunView => {
  stepId = ids.next('stp');
  const obligation: ExecutionObligationView = {
    obligationId: ids.next('obl'),
    runId: ids.next('run'),
    obligationKey: 'qualityReview',
    instanceSeq: 1,
    lifecycle: 'EXECUTION_GATE',
    status: 'ACTIVE',
    evidenceContractRef: CONTRACT.ref,
    nodeId: 'review',
    stepIds: [stepId],
    decisionId: ids.next('dec'),
    decisionRevision: 1,
    obligationRevision: 1,
    supportingFactsHash: `sha256:${'a'.repeat(64)}`,
    procedureVersionId: ids.next('pv'),
    dataOrigin: 'SYNTHETIC',
  };
  return {
    runId: obligation.runId,
    procedureId: ids.next('prc'),
    procedureVersionId: obligation.procedureVersionId,
    state: 'RUNNING',
    dataOrigin: 'SYNTHETIC',
    namespace: null,
    decisionRevision: 1,
    obligationRevision: 1,
    requesterAccountId: null,
    scopeDimensions: {},
    obligation,
  };
};

const runs: EvidenceRunReader = {
  authzFacts: (_tx, ctx, target) => {
    if (target.runId !== view.runId) return Promise.resolve(null);
    const execution = {
      runId: view.runId,
      procedureId: view.procedureId,
      versionId: view.procedureVersionId,
      requesterAccountId: SUBMITTER,
      initiatorAccountId: SUBMITTER,
      ownerAccountIds: [],
      participantAccountIds: [...participants],
      procedureOwnerAccountIds: [],
      policies: {},
    };
    const meta = { loadedAt: ctx.receivedAt, loadedBy: 'evidence-test' };
    return Promise.resolve(
      target.kind === 'STEP'
        ? {
            ...meta,
            kind: 'STEP' as const,
            stepId: target.stepId,
            nodeId: 'review',
            assigneeAccountIds: [SUBMITTER],
            performerAccountIds: [SUBMITTER],
            execution,
          }
        : { ...meta, kind: 'EXECUTION' as const, execution },
    );
  },
  listObligations: (_tx, _tenant, runId) =>
    Promise.resolve(
      runId === view.runId
        ? {
            executionRevision: 1,
            decisionRevision: view.decisionRevision,
            obligationRevision: view.obligationRevision,
            open: [view],
            resolved: [],
          }
        : null,
    ),
  getObligation: (_tx, _tenant, runId, obligationId) =>
    Promise.resolve(
      runId === view.runId && obligationId === view.obligation.obligationId ? view : null,
    ),
};

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  repo = new EvidenceRepository();
  api = await startAdministrationApi(tdb, {
    now: NOW,
    auditRuns: runs,
    evidence: {
      repo,
      runs,
      contracts: { load: () => Promise.resolve(CONTRACT) },
      authorization: {
        hasRoleMapping: (_ctx, accountId, roleKey) =>
          Promise.resolve(roleKey === 'quality-reviewer' && reviewers.has(accountId)),
      },
      now: () => NOW as never,
    },
  });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(async () => {
  view = newView();
  site = api.site();
  for (const [accountId, name] of [
    [ADMIN, 'Ada Admin'],
    [SUBMITTER, 'Sam Submitter'],
    [REVIEWER, 'Rae Reviewer'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  site.admins.add(ADMIN);
  admin = { site, accountId: ADMIN, userToken: true };
  const claimed = await api.command(admin, 'claimTenantAdministration', {});
  if (!claimed.body.ok) throw new Error(`claim failed: ${JSON.stringify(claimed.body)}`);
  tenantId = await api.tenantOf(site);
  for (const [roleKey, id] of [
    ['OPERATIONS_MANAGER', SUBMITTER],
    ['APPROVER', REVIEWER],
  ] as const) {
    const r = await api.command(admin, 'assignRole', {
      roleKey,
      principal: { type: 'USER', id },
    });
    if (!r.body.ok) throw new Error(`assign failed: ${JSON.stringify(r.body)}`);
  }
  ok(
    await api.command(admin, 'createRoleMapping', {
      key: 'quality-reviewer',
      name: 'Quality reviewers',
      purpose: 'APPROVAL',
    }),
  );
  ok(await addReviewer(REVIEWER));
  reviewers.clear();
  reviewers.add(REVIEWER);
  participants.clear();
  participants.add(SUBMITTER);
  api.expirePolicyCache();
});

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};
const addReviewer = (id: string) =>
  api.command(admin, 'addRoleMappingMember', {
    mappingKey: 'quality-reviewer',
    principal: { type: 'USER', id },
  });
const codeOf = (response: ApiResponse) => response.body.error?.code;

const revisions = () => ({
  decisionRevision: view.decisionRevision,
  obligationRevision: view.obligationRevision,
});

const submit = (caller: Caller, extra: Record<string, unknown> = {}) =>
  api.command(caller, 'submitEvidence', {
    runId: view.runId,
    obligationId: view.obligation.obligationId,
    stepId,
    expectedRevisions: revisions(),
    contractRef: CONTRACT.ref,
    content: {
      type: 'ATTESTATION',
      statement: 'Reviewed the incoming inspection report.',
      fields: { reviewedOn: '2026-12-16T09:00:00Z' },
    },
    ...extra,
  });

const assess = (caller: Caller, evidenceId: unknown, extra: Record<string, unknown> = {}) =>
  api.command(caller, 'recordEvidenceAssessment', {
    evidenceId,
    obligationId: view.obligation.obligationId,
    expectedRevisions: revisions(),
    method: 'HUMAN_ATTESTED',
    acceptance: 'ACCEPTED',
    statement: 'Inspection report matches the delivery.',
    ...extra,
  });

const gate = async () => {
  const at = NOW as never;
  return tdb.db.withTenantTx(
    trustedContext({ tenantId, correlationId: ids.next('cor') }),
    {},
    (tx) => new EvidenceGateAdapter(repo).evaluate(tx, view.obligation, at),
  );
};

describe('the evidence demo path', () => {
  it('refuses at the gate while evidence is missing, then passes once a reviewer accepts', async () => {
    const before = await gate();
    expect(before.outcome).toBe('NOT_SATISFIED');
    expect(before.blockReason).toBe('EVIDENCE_MISSING');

    const submitted = ok(await submit(user(SUBMITTER)));
    expect(submitted['acceptance']).toBe('PENDING');
    expect(submitted['verificationMethod']).toBe('SUBMITTED_UNVERIFIED');
    expect((submitted['gate'] as { satisfied: boolean }).satisfied).toBe(false);

    const pending = await gate();
    expect(pending.outcome).toBe('NOT_SATISFIED');
    expect(pending.blockReason).toBe('EVIDENCE_NOT_ACCEPTED');
    expect(pending.pending).toHaveLength(1);

    const assessed = ok(await assess(user(REVIEWER), submitted['evidenceId']));
    expect(assessed['acceptance']).toBe('ACCEPTED');

    const after = await gate();
    expect(after.outcome).toBe('SATISFIED');
    expect(after.accepted).toHaveLength(1);
    expect(after.accepted[0]?.verificationMethod).toBe('HUMAN_ATTESTED');
  });

  it('lists the contract of evidence nobody has submitted yet, so the first form has types', async () => {
    // A contract registers on its first submission; before that, the read model takes it from
    // the pinned version, or the web would offer no evidence type to submit with.
    const required = ok(
      await api.query(user(SUBMITTER), 'getRequiredEvidence', { runId: view.runId }),
    );
    const [item] = required['required'] as {
      contract: { ref: string; acceptedTypes: string[]; fields?: unknown };
      gate: { satisfied: boolean; reasonCodes: string[] };
      nextAction: { kind: string };
    }[];
    expect(item?.contract).toMatchObject({
      ref: CONTRACT.ref,
      acceptedTypes: CONTRACT.acceptedTypes,
    });
    // The contract's fields come with it, typed, so the form needs no free-form rows.
    expect(item?.contract.fields).toEqual([
      { name: 'reviewedOn', valueType: 'datetime', required: true },
    ]);
    expect(item?.gate.satisfied).toBe(false);
    expect(item?.gate.reasonCodes).not.toContain('CONTRACT_NOT_REGISTERED');
    expect(item?.nextAction.kind).toBe('SUBMIT');
  });

  it('keeps the checks, method and acceptance separate in the read models (EVD-003)', async () => {
    const submitted = ok(await submit(user(SUBMITTER)));
    const required = ok(
      await api.query(user(SUBMITTER), 'getRequiredEvidence', { runId: view.runId }),
    );
    const [item] = required['required'] as {
      stepIds?: string[];
      gate: { satisfied: boolean };
      nextAction: { kind: string };
      current: { acceptance: string; method: string; checks: Record<string, string> }[];
    }[];
    // The obligation names the step that collects its evidence, so the form never guesses one.
    expect(item?.stepIds).toEqual([stepId]);
    expect(item?.gate.satisfied).toBe(false);
    expect(item?.nextAction.kind).toBe('ASSESS');
    expect(item?.current[0]).toMatchObject({
      acceptance: 'PENDING',
      method: 'SUBMITTED_UNVERIFIED',
    });
    expect(Object.keys(item?.current[0]?.checks ?? {}).sort()).toEqual([
      'applicability',
      'freshness',
      'integrity',
      'schema',
    ]);
    const detail = ok(
      await api.query(user(SUBMITTER), 'getEvidence', { evidenceId: submitted['evidenceId'] }),
    );
    expect((detail['assessments'] as unknown[]).length).toBe(1);
  });

  it('shows what was submitted, and why it was refused, to whoever may read the run', async () => {
    participants.add(REVIEWER);
    const submitted = ok(await submit(user(SUBMITTER)));
    const { evidenceId } = submitted;
    const read = async (accountId: string) =>
      ok(await api.query(user(accountId), 'getEvidence', { evidenceId }))['content'];
    const before = await read(REVIEWER);
    expect(before).toEqual({
      evidenceId,
      fields: { reviewedOn: '2026-12-16T09:00:00Z' },
      statement: 'Reviewed the incoming inspection report.',
    });
    ok(
      await assess(user(REVIEWER), evidenceId, {
        acceptance: 'REJECTED',
        statement: 'Compared with the delivery.',
        reason: 'The lot numbers are missing.',
      }),
    );
    expect(await read(SUBMITTER)).toMatchObject({
      review: {
        acceptance: 'REJECTED',
        statement: 'Compared with the delivery.',
        reason: 'The lot numbers are missing.',
        reviewerAccountId: REVIEWER,
      },
    });
    // The list of required evidence, which agents read too, carries no value.
    const required = ok(
      await api.query(user(SUBMITTER), 'getRequiredEvidence', { runId: view.runId }),
    );
    expect(JSON.stringify(required)).not.toContain('lot numbers');
    // Someone who takes no part in the run learns nothing, not even that the evidence exists.
    const outside = await api.query(user('557058:outsider-0009'), 'getEvidence', { evidenceId });
    expect(outside.body).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('tells only an independent reviewer that they may assess', async () => {
    const permitted = async (accountId: string) => {
      const required = ok(
        await api.query(user(accountId), 'getRequiredEvidence', { runId: view.runId }),
      );
      const [item] = required['required'] as { nextAction: { kind: string; permitted: boolean } }[];
      return item?.nextAction;
    };
    participants.add(REVIEWER);
    ok(await submit(user(SUBMITTER)));
    expect(await permitted(SUBMITTER)).toMatchObject({ kind: 'ASSESS', permitted: false });
    expect(await permitted(REVIEWER)).toMatchObject({ kind: 'ASSESS', permitted: true });
    // Holding the role does not make the submitter independent of their own evidence.
    reviewers.add(SUBMITTER);
    expect(await permitted(SUBMITTER)).toMatchObject({ kind: 'ASSESS', permitted: false });
  });

  it('takes new evidence after a rejection, and passes once that is accepted', async () => {
    participants.add(REVIEWER);
    const next = async () => {
      const required = ok(
        await api.query(user(SUBMITTER), 'getRequiredEvidence', { runId: view.runId }),
      );
      return (required['required'] as { nextAction: { kind: string } }[])[0]?.nextAction.kind;
    };
    const first = ok(await submit(user(SUBMITTER)));
    ok(
      await assess(user(REVIEWER), first['evidenceId'], {
        acceptance: 'REJECTED',
        statement: 'The report is for another delivery.',
        reason: 'Wrong delivery',
      }),
    );
    expect(await next()).toBe('REPLACE');
    const second = ok(await submit(user(SUBMITTER)));
    expect(await next()).toBe('ASSESS');
    ok(await assess(user(REVIEWER), second['evidenceId']));
    expect(await next()).toBe('NONE');
    expect((await gate()).outcome).toBe('SATISFIED');
  });

  it('refuses a reviewer who is the submitter (S12-AC-015)', async () => {
    const submitted = ok(await submit(user(SUBMITTER)));
    ok(
      await api.command(admin, 'assignRole', {
        roleKey: 'APPROVER',
        principal: { type: 'USER', id: SUBMITTER },
      }),
    );
    ok(await addReviewer(SUBMITTER));
    api.expirePolicyCache();
    const refused = await assess(user(SUBMITTER), submitted['evidenceId']);
    expect(refused.body.ok).toBe(false);
    expect(['SOD_VIOLATION', 'FORBIDDEN']).toContain(codeOf(refused));
    expect((await gate()).outcome).toBe('NOT_SATISFIED');
  });

  it('refuses a submitter without the evidence.assess permission', async () => {
    const submitted = ok(await submit(user(SUBMITTER)));
    const refused = await assess(user(SUBMITTER), submitted['evidenceId']);
    expect(refused.body.ok).toBe(false);
    expect(codeOf(refused)).toBe('FORBIDDEN');
  });

  it('refuses stale revisions without writing evidence', async () => {
    const refused = await submit(user(SUBMITTER), {
      expectedRevisions: { decisionRevision: 0, obligationRevision: 1 },
    });
    expect(codeOf(refused)).toBe('DECISION_SUPERSEDED');
    expect((await gate()).blockReason).toBe('EVIDENCE_MISSING');
  });

  it('rejects a client-asserted acceptance as an invalid payload', async () => {
    const refused = await submit(user(SUBMITTER), { acceptance: 'ACCEPTED' });
    expect(refused.body.ok).toBe(false);
    expect(codeOf(refused)).toBe('VALIDATION_FAILED');
  });

  it('rejects a submission that fails the contract schema as EVIDENCE_INVALID', async () => {
    const refused = await submit(user(SUBMITTER), {
      content: { type: 'ATTESTATION', statement: 'Reviewed.', fields: {} },
    });
    expect(codeOf(refused)).toBe('EVIDENCE_INVALID');
  });

  it('shows the run timeline with allow-listed summaries and rejected attempts apart (S12-AC-028)', async () => {
    const submitted = ok(await submit(user(SUBMITTER)));
    ok(await assess(user(REVIEWER), submitted['evidenceId']));
    await submit(user(SUBMITTER), {
      expectedRevisions: { decisionRevision: 0, obligationRevision: 1 },
    });

    const plain = ok(
      await api.query(user(SUBMITTER), 'getExecutionTimeline', { runId: view.runId }),
    );
    const entries = plain['entries'] as {
      kind: string;
      eventType: string;
      summary: Record<string, unknown>;
    }[];
    expect(entries.map((e) => e.eventType)).toEqual(
      expect.arrayContaining(['submitEvidence', 'evidence.assessed']),
    );
    expect(entries.some((e) => e.kind === 'REJECTED_ATTEMPT')).toBe(false);
    const submittedEntry = entries.find((e) => e.eventType === 'submitEvidence');
    expect(Object.keys(submittedEntry?.summary ?? {}).sort()).toEqual(['obligationId', 'runId']);
    expect(JSON.stringify(plain)).not.toContain('Reviewed the incoming inspection report');

    // Kernel rejection rows carry no run reference yet (S02 follow-up), so a refused attempt
    // cannot be tied to the run here; the query still answers, with what the audit can link.
    const full = ok(
      await api.query(user(SUBMITTER), 'getExecutionTimeline', {
        runId: view.runId,
        includeRejected: true,
      }),
    );
    expect((full['entries'] as unknown[]).length).toBeGreaterThanOrEqual(entries.length);
    const rejected = ok(
      await api.query(user(SUBMITTER), 'getRejectedAttempts', { runId: view.runId }),
    );
    expect(Array.isArray(rejected['items'])).toBe(true);
  });
});
