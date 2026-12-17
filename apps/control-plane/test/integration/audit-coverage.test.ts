import { confluenceFixtures } from '@procedureos/atlassian-gateway/testing';
import type { TenantId } from '@procedureos/contracts';
import {
  FlagRegistry,
  TaskRegistry,
  defineFlag,
  defineTask,
  isAuthenticatedOnly,
} from '@procedureos/kernel';
import type { PipelineStage } from '@procedureos/kernel';
import {
  createTestDatabase,
  loadDataCatalog,
  restrictedAuditPayloadFields,
  uncoveredCommands,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { EvidenceVerifierRegistry } from '../../src/modules/evidence/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import {
  CAPA_88,
  DEMO_ACCOUNTS,
  EXTRA_SITES,
  PROCEDURE_KEY,
  QR_101,
  QR_101_ISSUE_ID,
  STRANGER,
  U1,
  U2,
  U3,
  publishReferenceProcedure,
  resultOf,
  startDemoWorld,
} from './support/demo-world.js';
import type { DemoWorld } from './support/demo-world.js';
import { allowingAuthorization, emptyLedger, fakeCompiler } from './support/procedure-world.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * T02-028 (AUD-001, AUD-004; S02-AC-018, S02-AC-019 part): registry-wide audit proofs over every
 * command the `api` process serves, composed as `main-api.ts` composes them
 * (`registerProcessCommands`) behind the HTTP server with the real IAM authorization service.
 *
 * - Every registered command has a fixture here, or the suite fails: a command a module registers
 *   later cannot go unproven.
 * - For each: a success writes exactly one `COMMAND` row, and each post-authentication refusal
 *   provokable over HTTP for any command (S3 envelope, S4 payload, S6 flag, S9 authorization, S10
 *   key reuse, S11 missing aggregate) writes exactly one `REJECTION` row and nothing else. S5
 *   (HTTP callers are always users), S12 handler failures and S14 exhausted retries are proven
 *   per command by the kernel's stage-matrix kit (`packages/kernel/test/integration`); the
 *   rejection recorder is command-agnostic.
 * - Every registered audit payload schema carries no field the data catalog classifies
 *   `RESTRICTED` (S02-DR-077).
 */
const NOW = '2026-12-11T12:00:00.000Z';
const ADMIN = '557058:coverage-admin-0001';
const MEMBER = '557058:coverage-member-0002';
const REASON = 'Coverage proof for the audit trail';
const FLAG = 'pos.coverage.enabled';
const MAPPING = 'coverage-approvers';
const TASK = 'coverage.probe';

const flagDefinitions = new FlagRegistry()
  .register(
    defineFlag({
      key: FLAG,
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'A flag setFeatureFlag may override in the coverage suite',
    }),
  )
  .seal();

const tasks = new TaskRegistry()
  .register(
    defineTask({
      key: TASK,
      payload: z.strictObject({ label: z.string().max(16) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    }),
  )
  .seal();

let tdb: TestDatabase;
let api: AdministrationApi;
let demo: DemoWorld;

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, {
    now: NOW,
    tasks,
    flagDefinitions,
    procedure: {
      compiler: fakeCompiler(),
      ledger: emptyLedger,
      authorization: allowingAuthorization,
    },
  });
  // Gated commands run with their flag on; their S6 check turns it off for one tenant.
  for (const name of api.commands.names()) {
    const flag = api.commands.get(name)?.flag;
    if (flag !== undefined) api.flags.set(flag, true);
  }
  // The run path needs the execution, runtime, evidence, qualification and integration modules,
  // which the administration harness above leaves out.
  demo = await startDemoWorld(tdb, { verifiers });
  await publishReferenceProcedure(demo);
  for (const name of demo.api.commands.names()) {
    const flag = demo.api.commands.get(name)?.flag;
    if (flag !== undefined) demo.api.flags.set(flag, true);
  }
}, 240_000);

afterAll(async () => {
  await demo.api.stop();
  await api.stop();
  await tdb.stop();
});

type Expected = { readonly aggregate: string; readonly id: string; readonly revision: number };

/** A fresh site: a site administrator and a member without roles, before anyone claimed it. */
type World = { readonly site: ScriptedSite; readonly admin: Caller; readonly member: Caller };

/** One successful request of the command, for the world's administrator. */
type Arranged = {
  readonly payload: Record<string, unknown>;
  readonly expected?: readonly Expected[];
  /** Who sends it; default: the world's administrator. */
  readonly sender?: Caller;
  /** The run the command targets, when it names one. */
  readonly runId?: string;
  /** Free text the payload carries: it must never reach an audit row. */
  readonly privateText?: readonly string[];
};

/** A domain refusal the handler raises after S11: one `REJECTION` row at S12. */
type Refusal = {
  readonly title: string;
  readonly code: string;
  readonly stage?: PipelineStage;
  /**
   * Audit actions the refusal legitimately leaves behind: a checkpoint commits independently of
   * the command it refuses (S10-DR-066).
   */
  readonly alsoWrites?: readonly string[];
  /** A request that, sent as `sender`, is refused with `code`. */
  arrange(world: World): Promise<Arranged>;
};

/** What a success writes for the actor and the target beyond one `COMMAND` row. */
type AuditExpectation = {
  /** At least this many `TRANSITION` rows. */
  readonly transitions: number;
  /**
   * The `COMMAND` row's target: the arranged run, the run the result names, a step as the row's
   * subject (the run on its `TRANSITION` row), or an evidence version as the row's aggregate with
   * the arranged run on both the `COMMAND` and the `TRANSITION` row.
   */
  readonly run: 'ARRANGED' | 'RESULT' | 'STEP_SUBJECT' | 'EVIDENCE_AGGREGATE';
};

type Fixture = {
  /** As registered: `AUTHENTICATED_ONLY` commands check no permission at S9. */
  readonly authenticatedOnly?: true;
  /** As registered: the flag S6 gates the command by. */
  readonly flag?: string;
  /** The world's member is refused at S9 with this code. Default `FORBIDDEN`. */
  readonly denied?: 'FORBIDDEN' | 'NOT_FOUND';
  /** Cases the generic checks cannot provoke for this command, with the reason. */
  readonly notApplicable?: { readonly s10?: string };
  /** Run-path commands: the audit detail one success must show. */
  readonly audit?: AuditExpectation;
  readonly refusals?: readonly Refusal[];
  arrange(world: World): Promise<Arranged>;
};

/** A harness over one composed `api` process and how its fixtures open a world. */
type Suite = {
  readonly api: () => AdministrationApi;
  open(): Promise<World>;
  /** The tenant a world's rows belong to. */
  tenantOf(world: World): Promise<TenantId>;
};

const administrationSuite: Suite = {
  api: () => api,
  open: () => Promise.resolve(freshWorld()),
  tenantOf: (world) => api.tenantOf(world.site),
};

function freshWorld(): World {
  const site = api.site();
  site.accounts.set(ADMIN, 'Ada Admin');
  site.accounts.set(MEMBER, 'Mo Member');
  site.admins.add(ADMIN);
  return {
    site,
    admin: { site, accountId: ADMIN, userToken: true },
    member: { site, accountId: MEMBER, userToken: true },
  };
}

function ok(response: ApiResponse): Record<string, unknown> {
  if (!response.body.ok) throw new Error(`arrangement failed: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
}

/** The administrator claims the fresh tenant (T03-016); the policy cache then sees the grant. */
async function claimed(world: World): Promise<TenantId> {
  ok(await api.command(world.admin, 'claimTenantAdministration', {}));
  api.expirePolicyCache();
  return api.tenantOf(world.site);
}

async function seedDeadLetterItem(tenantId: TenantId): Promise<string> {
  const id = api.ids.next('dlq');
  await tdb.postgres.sql(
    `INSERT INTO kernel.dead_letter_items
       (id, tenant_id, source_kind, task, job_key, original_payload, attempts, first_failed_at,
        last_failed_at, last_error_code, last_error_class, error_fingerprint, status,
        correlation_id, created_at, updated_at)
     VALUES ($1, $2, 'JOB', $3, 'probe-job', '{"label":"probe"}'::jsonb, 10,
             $4::timestamptz - interval '1 hour', $4::timestamptz - interval '1 hour',
             'PERMANENT:CONNECTION_REVOKED', 'PERMANENT', $5, 'OPEN', $6, $4, $4)`,
    [id, tenantId, TASK, NOW, `sha256:${'0'.repeat(64)}`, api.ids.next('cor')],
  );
  return id;
}

async function createdMapping(world: World): Promise<string> {
  await claimed(world);
  const created = ok(
    await api.command(world.admin, 'createRoleMapping', {
      key: MAPPING,
      name: 'Coverage approvers',
      purpose: 'APPROVAL',
    }),
  );
  return String(created['roleMappingId']);
}

/** The administrator also owns procedures: `PROCEDURE_OWNER` carries `procedure.create`. */
async function procedureOwning(world: World): Promise<void> {
  await claimed(world);
  ok(
    await api.command(world.admin, 'assignRole', {
      roleKey: 'PROCEDURE_OWNER',
      principal: { type: 'USER', id: ADMIN },
    }),
  );
  api.expirePolicyCache();
}

async function createdProcedure(world: World): Promise<string> {
  await procedureOwning(world);
  const created = ok(
    await api.command(world.admin, 'createProcedure', {
      key: 'coverage.procedure',
      name: 'Coverage procedure',
    }),
  );
  return String(created['procedureId']);
}

async function createdDraft(world: World): Promise<{ procedureId: string; draftId: string }> {
  const procedureId = await createdProcedure(world);
  const draft = ok(
    await api.command(world.admin, 'createProcedureDraft', { procedureId, origin: 'MANUAL' }),
  );
  return { procedureId, draftId: String(draft['draftId']) };
}

const MAPPING_PROPOSAL = {
  canonicalKind: 'SUPPLIER_SITE',
  canonicalId: 'SUP-ACME-SITE-01',
  externalSystem: 'JIRA',
  externalRefType: 'JIRA_FIELD_VALUE',
  externalFieldKey: 'supplierDisplayText',
  externalValue: 'Acme Site A',
  rationale: 'Display name confirmed against the Acme site list.',
};

const SUBMISSION = {
  semver: '1.0.0',
  releaseNotes: 'First release',
  effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
  applicability: { kind: 'ALL_SCOPES' },
};

/** The administrator's candidate, submitted for review. */
async function submittedCandidate(
  world: World,
): Promise<{ versionId: string; candidateHash: string }> {
  const { draftId } = await createdDraft(world);
  const submitted = ok(
    await api.command(
      world.admin,
      'submitProcedureForReview',
      { draftId, ...SUBMISSION },
      { expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }] },
    ),
  );
  return {
    versionId: String(submitted['versionId']),
    candidateHash: String(submitted['candidateHash']),
  };
}

/** Every command `registerProcessCommands` registers, arranged for one success. */
const fixtures: Readonly<Record<string, Fixture>> = {
  importSource: {
    // `source.import` comes with the author role; the scripted site serves the page.
    async arrange(world) {
      await claimed(world);
      ok(
        await api.command(world.admin, 'assignRole', {
          roleKey: 'PROCEDURE_AUTHOR',
          principal: { type: 'USER', id: ADMIN },
        }),
      );
      api.expirePolicyCache();
      return {
        payload: { source: { kind: 'CONFLUENCE_PAGE', pageId: confluenceFixtures.PAGE_ID } },
      };
    },
  },
  refreshSource: {
    // `source.refresh` comes with the author role; the source is the page the author imported.
    async arrange(world) {
      await claimed(world);
      ok(
        await api.command(world.admin, 'assignRole', {
          roleKey: 'PROCEDURE_AUTHOR',
          principal: { type: 'USER', id: ADMIN },
        }),
      );
      api.expirePolicyCache();
      const imported = ok(
        await api.command(world.admin, 'importSource', {
          source: { kind: 'CONFLUENCE_PAGE', pageId: confluenceFixtures.PAGE_ID },
        }),
      );
      return { payload: { sourceId: String(imported['sourceId']), mode: 'CHECK_ONLY' } };
    },
  },
  proposeSubjectMapping: {
    // `source.import` comes with the author role.
    async arrange(world) {
      await claimed(world);
      ok(
        await api.command(world.admin, 'assignRole', {
          roleKey: 'PROCEDURE_AUTHOR',
          principal: { type: 'USER', id: ADMIN },
        }),
      );
      api.expirePolicyCache();
      return { payload: MAPPING_PROPOSAL };
    },
  },
  reviewSubjectMapping: {
    // The member proposes; the administrator, a control owner, reviews.
    async arrange(world) {
      await claimed(world);
      for (const [roleKey, id] of [
        ['PROCEDURE_AUTHOR', MEMBER],
        ['PUBLISHER_CONTROL_OWNER', ADMIN],
      ] as const) {
        ok(
          await api.command(world.admin, 'assignRole', {
            roleKey,
            principal: { type: 'USER', id },
          }),
        );
      }
      api.expirePolicyCache();
      const proposed = ok(
        await api.command(world.member, 'proposeSubjectMapping', MAPPING_PROPOSAL),
      );
      return {
        payload: {
          mappingId: proposed['mappingId'],
          decision: 'APPROVE',
          rationale: 'Checked against the site list.',
        },
      };
    },
  },
  recordIssueSecurityAttestation: {
    // The administrator is a Jira administrator, so the scheme read is allowed.
    async arrange(world) {
      await claimed(world);
      return { payload: {} };
    },
  },
  setFeatureFlag: {
    async arrange(world) {
      await claimed(world);
      return { payload: { key: FLAG, value: { type: 'boolean', enabled: true }, reason: REASON } };
    },
  },
  replayDeadLetterItem: {
    async arrange(world) {
      const id = await seedDeadLetterItem(await claimed(world));
      return {
        payload: { dlqId: id },
        expected: [{ aggregate: 'dead_letter_item', id, revision: 1 }],
      };
    },
  },
  discardDeadLetterItem: {
    async arrange(world) {
      const id = await seedDeadLetterItem(await claimed(world));
      return {
        payload: { dlqId: id, reason: REASON },
        expected: [{ aggregate: 'dead_letter_item', id, revision: 1 }],
      };
    },
  },
  assignRole: {
    async arrange(world) {
      await claimed(world);
      return { payload: { roleKey: 'PROCEDURE_AUTHOR', principal: { type: 'USER', id: MEMBER } } };
    },
  },
  revokeRoleAssignment: {
    async arrange(world) {
      await claimed(world);
      const assigned = ok(
        await api.command(world.admin, 'assignRole', {
          roleKey: 'PROCEDURE_AUTHOR',
          principal: { type: 'USER', id: MEMBER },
        }),
      );
      const id = String(assigned['roleMemberId']);
      return {
        payload: { roleMemberId: id, reason: REASON },
        expected: [{ aggregate: 'role_member', id, revision: 1 }],
      };
    },
  },
  createRoleMapping: {
    async arrange(world) {
      await claimed(world);
      return { payload: { key: MAPPING, name: 'Coverage approvers', purpose: 'APPROVAL' } };
    },
  },
  updateRoleMapping: {
    async arrange(world) {
      const id = await createdMapping(world);
      return {
        payload: { key: MAPPING, name: 'Coverage approvers (EU)' },
        expected: [{ aggregate: 'role_mapping', id, revision: 1 }],
      };
    },
  },
  archiveRoleMapping: {
    async arrange(world) {
      const id = await createdMapping(world);
      return {
        payload: { key: MAPPING },
        expected: [{ aggregate: 'role_mapping', id, revision: 1 }],
      };
    },
  },
  addRoleMappingMember: {
    async arrange(world) {
      await createdMapping(world);
      return { payload: { mappingKey: MAPPING, principal: { type: 'USER', id: MEMBER } } };
    },
  },
  removeRoleMappingMember: {
    async arrange(world) {
      await createdMapping(world);
      const added = ok(
        await api.command(world.admin, 'addRoleMappingMember', {
          mappingKey: MAPPING,
          principal: { type: 'USER', id: MEMBER },
        }),
      );
      const id = String(added['roleMemberId']);
      return {
        payload: { roleMemberId: id, reason: REASON },
        expected: [{ aggregate: 'role_member', id, revision: 1 }],
      };
    },
  },
  updateTenantSettings: {
    async arrange(world) {
      await claimed(world);
      const view = ok(await api.query(world.admin, 'getTenantSettings', {}));
      return {
        payload: { patch: { orgName: 'Coverage Industrial Systems (synthetic)' } },
        expected: [
          {
            aggregate: 'tenant_settings',
            id: String(view['tenantId']),
            revision: Number(view['revision']),
          },
        ],
      };
    },
  },
  createProcedure: {
    async arrange(world) {
      await procedureOwning(world);
      return { payload: { key: 'coverage.procedure', name: 'Coverage procedure' } };
    },
  },
  updateProcedureMetadata: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const id = await createdProcedure(world);
      return {
        payload: { procedureId: id, name: 'Coverage procedure (renamed)' },
        expected: [{ aggregate: 'procedure', id, revision: 1 }],
      };
    },
  },
  archiveProcedure: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const id = await createdProcedure(world);
      return {
        payload: { procedureId: id },
        expected: [{ aggregate: 'procedure', id, revision: 1 }],
      };
    },
  },
  createProcedureDraft: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const id = await createdProcedure(world);
      return { payload: { procedureId: id, origin: 'MANUAL' } };
    },
  },
  saveProcedureDraft: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const { draftId } = await createdDraft(world);
      return {
        payload: {
          draftId,
          saveKind: 'EXPLICIT',
          document: { schemaVersion: '1.1', key: 'coverage.procedure' },
        },
        expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }],
      };
    },
  },
  abandonProcedureDraft: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const { draftId } = await createdDraft(world);
      return {
        payload: { draftId },
        expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }],
      };
    },
  },
  validateProcedure: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const { draftId } = await createdDraft(world);
      return { payload: { draftId, expectedDraftRevision: 1 } };
    },
  },
  submitProcedureForReview: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const { draftId } = await createdDraft(world);
      return {
        payload: {
          draftId,
          semver: '1.0.0',
          releaseNotes: 'First release',
          effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
          applicability: { kind: 'ALL_SCOPES' },
        },
        expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }],
      };
    },
  },
  withdrawProcedureSubmission: {
    denied: 'NOT_FOUND',
    async arrange(world) {
      const { versionId } = await submittedCandidate(world);
      return { payload: { versionId } };
    },
  },
  recordProcedureReview: {
    // The member owns the procedure and submits it; the administrator reviews it.
    async arrange(world) {
      await claimed(world);
      for (const [roleKey, id] of [
        ['PROCEDURE_OWNER', MEMBER],
        ['PROCEDURE_AUTHOR', MEMBER],
        ['PROCEDURE_REVIEWER', ADMIN],
      ] as const) {
        ok(
          await api.command(world.admin, 'assignRole', {
            roleKey,
            principal: { type: 'USER', id },
          }),
        );
      }
      api.expirePolicyCache();
      const created = ok(
        await api.command(world.member, 'createProcedure', {
          key: 'coverage.reviewed',
          name: 'Coverage reviewed',
        }),
      );
      const draft = ok(
        await api.command(world.member, 'createProcedureDraft', {
          procedureId: created['procedureId'],
          origin: 'MANUAL',
        }),
      );
      const draftId = String(draft['draftId']);
      const submitted = ok(
        await api.command(
          world.member,
          'submitProcedureForReview',
          { draftId, ...SUBMISSION },
          { expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }] },
        ),
      );
      return {
        payload: {
          versionId: submitted['versionId'],
          candidateHash: submitted['candidateHash'],
          outcome: 'APPROVE',
        },
      };
    },
  },
  publishProcedureVersion: {
    // As for the review: the member submits; the administrator reviews, then publishes.
    async arrange(world) {
      await claimed(world);
      for (const [roleKey, id] of [
        ['PROCEDURE_OWNER', MEMBER],
        ['PROCEDURE_AUTHOR', MEMBER],
        ['PROCEDURE_REVIEWER', ADMIN],
        ['PUBLISHER_CONTROL_OWNER', ADMIN],
      ] as const) {
        ok(
          await api.command(world.admin, 'assignRole', {
            roleKey,
            principal: { type: 'USER', id },
          }),
        );
      }
      api.expirePolicyCache();
      const created = ok(
        await api.command(world.member, 'createProcedure', {
          key: 'coverage.published',
          name: 'Coverage published',
        }),
      );
      const draft = ok(
        await api.command(world.member, 'createProcedureDraft', {
          procedureId: created['procedureId'],
          origin: 'MANUAL',
        }),
      );
      const draftId = String(draft['draftId']);
      const submitted = ok(
        await api.command(
          world.member,
          'submitProcedureForReview',
          { draftId, ...SUBMISSION },
          { expected: [{ aggregate: 'procedure_draft', id: draftId, revision: 1 }] },
        ),
      );
      const reviewed = {
        versionId: submitted['versionId'],
        candidateHash: submitted['candidateHash'],
      };
      ok(
        await api.command(world.admin, 'recordProcedureReview', {
          ...reviewed,
          outcome: 'APPROVE',
        }),
      );
      return { payload: reviewed };
    },
  },
  claimTenantAdministration: {
    authenticatedOnly: true,
    arrange() {
      return Promise.resolve({ payload: {} });
    },
  },
};

// The run path (S10-S13, S15): composed as `main-api.ts` composes it, in the R1 demo world.
// Each arrangement starts its own run and drives it, as real users, to the stage the command
// acts on: the containment evidence, the approvals and the decision follow the demo story.

const sqlOf = <T extends Record<string, unknown>>(text: string, params: readonly unknown[]) =>
  tdb.postgres.sql<T>(text, params);

let runCount = 0;
let siteCount = 0;

/** A supplier site no other run of this suite is scoped to (one current record per scope). */
function nextSite(): string {
  const site = EXTRA_SITES[siteCount];
  siteCount += 1;
  if (site === undefined) throw new Error('the demo world has no unused supplier site left');
  return site;
}

/** A run of the demo story, driven stage by stage by its personas. */
class DemoRun {
  private constructor(
    readonly id: string,
    private readonly world: DemoWorld,
    /** The supplier site the run is scoped to. */
    readonly siteId: string,
  ) {}

  /** U1 starts a new run for a request key no other run of this suite used. */
  static async start(world: DemoWorld, siteId: string = QR_101.supplierSiteId): Promise<DemoRun> {
    runCount += 1;
    const started = resultOf(
      await world.api.command(world.caller(U1), 'startExecution', startPayload(runCount, siteId)),
    );
    return new DemoRun(String(started['runId']), world, siteId);
  }

  async step(nodeId: string) {
    const [row] = await sqlOf<{ id: string; revision: string }>(
      `SELECT id, revision FROM step_executions WHERE run_id = $1 AND node_id = $2`,
      [this.id, nodeId],
    );
    if (row === undefined) throw new Error(`no step ${nodeId}`);
    return { id: row.id, revision: Number(row.revision) };
  }

  async stepRevision(nodeId: string): Promise<{ step: { id: string }; expected: Expected[] }> {
    const step = await this.step(nodeId);
    return {
      step,
      expected: [{ aggregate: 'step_execution', id: step.id, revision: step.revision }],
    };
  }

  async revisions() {
    const [row] = await sqlOf<{ decision_revision: string; obligation_revision: string }>(
      `SELECT decision_revision, obligation_revision FROM execution_runs WHERE id = $1`,
      [this.id],
    );
    return {
      decisionRevision: Number(row?.decision_revision),
      obligationRevision: Number(row?.obligation_revision),
    };
  }

  async obligation(key: string): Promise<string> {
    const [row] = await sqlOf<{ id: string }>(
      `SELECT id FROM execution_obligations WHERE run_id = $1 AND obligation_key = $2`,
      [this.id, key],
    );
    if (row === undefined) throw new Error(`no obligation ${key}`);
    return row.id;
  }

  private command(
    who: string,
    name: string,
    payload: Record<string, unknown>,
    expected?: Expected[],
  ) {
    return this.world.api.command(
      this.world.caller(who),
      name,
      payload,
      expected === undefined ? {} : { expected },
    );
  }

  async startStep(nodeId: string, who: string): Promise<void> {
    const { step, expected } = await this.stepRevision(nodeId);
    resultOf(await this.command(who, 'startStep', { runId: this.id, stepId: step.id }, expected));
  }

  /** The evidence payload for `nodeId`'s obligation, at the run's current revisions. */
  async evidencePayload(
    nodeId: string,
    obligationKey: string,
    contractRef: string,
    fields: object,
  ) {
    const step = await this.step(nodeId);
    return {
      runId: this.id,
      obligationId: await this.obligation(obligationKey),
      stepId: step.id,
      expectedRevisions: await this.revisions(),
      contractRef,
      content: { type: 'STRUCTURED_VALUE', fields },
    };
  }

  async submit(who: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return resultOf(await this.command(who, 'submitEvidence', payload));
  }

  async assessPayload(evidenceId: unknown, obligationId: unknown) {
    return {
      evidenceId,
      obligationId,
      expectedRevisions: await this.revisions(),
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      statement: ASSESSMENT_STATEMENT,
    };
  }

  /** Starts the evidence step, submits and has the reviewer accept; the step is not completed. */
  async collect(
    nodeId: string,
    obligationKey: string,
    contractRef: string,
    fields: object,
    people: { submitter: string; reviewer?: string },
  ) {
    await this.startStep(nodeId, people.submitter);
    const submitted = await this.submit(
      people.submitter,
      await this.evidencePayload(nodeId, obligationKey, contractRef, fields),
    );
    const obligationId = await this.obligation(obligationKey);
    if (people.reviewer !== undefined) {
      resultOf(
        await this.command(
          people.reviewer,
          'recordEvidenceAssessment',
          await this.assessPayload(submitted['evidenceId'], obligationId),
        ),
      );
    }
    return { evidenceId: String(submitted['evidenceId']), obligationId };
  }

  async complete(nodeId: string, who: string): Promise<void> {
    const { step, expected } = await this.stepRevision(nodeId);
    resultOf(
      await this.command(who, 'completeStep', { runId: this.id, stepId: step.id }, expected),
    );
  }

  async containment(people: { submitter: string; reviewer?: string }) {
    return this.collect(
      'collectContainment',
      'containment',
      'evidence:scoped-containment@1.0.0',
      containmentFields(this.siteId),
      people,
    );
  }

  /** The containment step done: the quality review waits for its approver. */
  async containmentDone() {
    await this.containment({ submitter: U1, reviewer: U2 });
    await this.complete('collectContainment', U1);
  }

  approvalPayload = async (nodeId: string) => {
    const step = await this.step(nodeId);
    return {
      stepId: step.id,
      outcome: 'APPROVE',
      comment: APPROVAL_COMMENT,
      expected: { stepRevision: step.revision, ...(await this.revisions()) },
    };
  };

  async approve(nodeId: string, who: string): Promise<void> {
    resultOf(await this.command(who, 'decideApproval', await this.approvalPayload(nodeId)));
  }

  /** Every approval and the identity evidence done: only the qualification decision is left. */
  async readyToDecide() {
    await this.containmentDone();
    await this.approve('qualityReview', U2);
    await this.approve('complianceReview', U3);
    await this.approve('approveRestrictedDisposition', U3);
    const document = (documentType: string) => ({
      documentType,
      issuer: 'Acme registry office',
      issueDate: '2026-01-15',
      expiryDate: '2027-12-31',
      documentRef: 'confluence-page:163901',
      appliesToSupplierId: QR_101.supplierId,
      appliesToSiteId: this.siteId,
    });
    await this.collect(
      'collectSupplierIdentity',
      'supplierIdentity',
      'evidence:supplier-identity@1.0.0',
      {
        legalName: 'Acme Components GmbH',
        registrationId: 'HRB-204-ACME',
        appliesToSupplierId: QR_101.supplierId,
        appliesToSiteId: this.siteId,
        documents: ['REGISTRATION_CERTIFICATE', 'TAX_CERTIFICATE', 'BANK_VERIFICATION'].map(
          document,
        ),
      },
      { submitter: U1, reviewer: U3 },
    );
    await this.complete('collectSupplierIdentity', U1);
    await this.approve('financeApproval', U2);
  }

  async decisionPayload() {
    const step = await this.step('recordQualificationDecision');
    const revisions = await this.revisions();
    return {
      runId: this.id,
      stepId: step.id,
      expectedDecisionRevision: revisions.decisionRevision,
      expectedObligationRevision: revisions.obligationRevision,
      requestedDisposition: 'QUALIFIED_WITH_RESTRICTIONS',
      restrictionInputs: {
        namedQualityOwnerAccountId: U2,
        receivingInspectionPlanRef: 'RIP-BRK-17-C',
      },
      conditionFollowUps: [{ obligationKey: 'effectivenessFollowUp', capaLinkId: CAPA_88 }],
      rationale: DECISION_RATIONALE,
    };
  }
}

const startPayload = (n: number, siteId: string = QR_101.supplierSiteId) => ({
  procedureKey: PROCEDURE_KEY,
  inputs: {
    ...QR_101,
    qualificationRequestKey: `QR-9${String(n).padStart(3, '0')}`,
    supplierSiteId: siteId,
  },
  linkedIssueRef: { issueId: QR_101_ISSUE_ID },
});

const containmentFields = (siteId: string = QR_101.supplierSiteId) => ({
  supplierId: QR_101.supplierId,
  supplierSiteId: siteId,
  receivingPlantId: QR_101.receivingPlantId,
  componentId: QR_101.componentId,
  componentRevision: QR_101.componentRevision,
  findingRefs: ['jira:issue:10204'],
  containmentActions: 'Suspect lots quarantined; 100% sort at receiving for BRK-17 rev C.',
  suspectBatchIds: ['LOT-2026-1201'],
  quarantinedQuantity: '240',
  sortInspectionReportRef: 'confluence-page:163900',
  containmentEffectiveAt: '2026-12-15T08:00:00.000Z',
  containmentStatus: 'CONTAINED',
});
const CONTAINMENT_ACTIONS = containmentFields().containmentActions;

const ASSESSMENT_STATEMENT = 'Checked against the source records for the scope (coverage).';
const APPROVAL_COMMENT = 'Reviewed for the exact supplier site, plant, component and revision.';
const DECISION_RATIONALE = 'Pilot supply only while NCR-204 and CAPA-88 stay open.';
const VERIFIER_KEY = 'adapter:jira-scoped-quality@1.0.0';

/** The one verifier the run suite wires: it cannot confirm, so it answers `UNABLE`. */
const verifiers: EvidenceVerifierRegistry = {
  get: (key) =>
    key === VERIFIER_KEY
      ? {
          key,
          version: '1.0.0',
          methods: ['SOURCE_CONFIRMED'],
          verify: () =>
            Promise.resolve({
              method: 'SOURCE_CONFIRMED',
              outcome: 'UNABLE',
              checks: {},
              reasonCodes: ['SOURCE_NOT_REACHABLE'],
              authoritative: false,
            }),
        }
      : undefined,
};

const asUser = (account: string): Caller => demo.caller(account);

/** Every run-path command, arranged for one success by the persona the demo story uses. */
const runFixtures: Readonly<Record<string, Fixture>> = {
  startExecution: {
    denied: 'FORBIDDEN',
    audit: { transitions: 1, run: 'RESULT' },
    arrange() {
      runCount += 1;
      return Promise.resolve({ sender: asUser(U1), payload: startPayload(runCount) });
    },
    refusals: [
      {
        title: 'a start for a procedure with no published version',
        code: 'NO_ELIGIBLE_VERSION',
        arrange() {
          runCount += 1;
          return Promise.resolve({
            sender: asUser(U1),
            payload: { ...startPayload(runCount), procedureKey: 'coverage.unpublished' },
          });
        },
      },
    ],
  },
  startStep: {
    denied: 'FORBIDDEN',
    audit: { transitions: 1, run: 'ARRANGED' },
    async arrange() {
      const run = await DemoRun.start(demo);
      const { step, expected } = await run.stepRevision('collectContainment');
      return {
        sender: asUser(U1),
        runId: run.id,
        payload: { runId: run.id, stepId: step.id },
        expected,
      };
    },
    refusals: [
      {
        title: 'a start from a stale step revision',
        code: 'CONFLICT_STALE_REVISION',
        stage: 'S11',
        async arrange() {
          const run = await DemoRun.start(demo);
          const { step, expected } = await run.stepRevision('collectContainment');
          const [first] = expected;
          return {
            sender: asUser(U1),
            runId: run.id,
            payload: { runId: run.id, stepId: step.id },
            expected: first === undefined ? [] : [{ ...first, revision: first.revision + 5 }],
          };
        },
      },
    ],
  },
  completeStep: {
    denied: 'FORBIDDEN',
    audit: { transitions: 1, run: 'ARRANGED' },
    async arrange() {
      const run = await DemoRun.start(demo);
      await run.containment({ submitter: U1, reviewer: U2 });
      const { step, expected } = await run.stepRevision('collectContainment');
      return {
        sender: asUser(U1),
        runId: run.id,
        payload: { runId: run.id, stepId: step.id },
        expected,
      };
    },
    refusals: [
      {
        title: 'a completion while the evidence is still pending review',
        code: 'EVIDENCE_NOT_ACCEPTED',
        async arrange() {
          const run = await DemoRun.start(demo);
          await run.containment({ submitter: U1 });
          const { step, expected } = await run.stepRevision('collectContainment');
          return {
            sender: asUser(U1),
            runId: run.id,
            payload: { runId: run.id, stepId: step.id },
            expected,
          };
        },
      },
    ],
  },
  decideApproval: {
    denied: 'NOT_FOUND',
    notApplicable: {
      s10: 'the approver loses the grant on the step once it is decided, so S9 refuses the retry first',
    },
    audit: { transitions: 1, run: 'STEP_SUBJECT' },
    async arrange() {
      const run = await DemoRun.start(demo);
      await run.containmentDone();
      return {
        sender: asUser(U2),
        runId: run.id,
        payload: await run.approvalPayload('qualityReview'),
        privateText: [APPROVAL_COMMENT],
      };
    },
    refusals: [
      {
        title: 'an approval decided against stale revisions',
        code: 'DECISION_SUPERSEDED',
        alsoWrites: ['context.snapshot.recorded'],
        async arrange() {
          const run = await DemoRun.start(demo);
          await run.containmentDone();
          const payload = await run.approvalPayload('qualityReview');
          const stale = {
            ...payload.expected,
            decisionRevision: payload.expected.decisionRevision - 1,
          };
          return { sender: asUser(U2), runId: run.id, payload: { ...payload, expected: stale } };
        },
      },
    ],
  },
  submitEvidence: {
    denied: 'NOT_FOUND',
    audit: { transitions: 1, run: 'ARRANGED' },
    async arrange() {
      const run = await DemoRun.start(demo);
      await run.startStep('collectContainment', U1);
      return {
        sender: asUser(U1),
        runId: run.id,
        payload: await run.evidencePayload(
          'collectContainment',
          'containment',
          'evidence:scoped-containment@1.0.0',
          containmentFields(),
        ),
        privateText: [CONTAINMENT_ACTIONS],
      };
    },
    refusals: [
      {
        title: 'a submission against a contract the obligation does not pin',
        code: 'EVIDENCE_NOT_APPLICABLE',
        async arrange() {
          const run = await DemoRun.start(demo);
          await run.startStep('collectContainment', U1);
          return {
            sender: asUser(U1),
            runId: run.id,
            payload: await run.evidencePayload(
              'collectContainment',
              'containment',
              'evidence:compliance-review@1.0.0',
              containmentFields(),
            ),
          };
        },
      },
    ],
  },
  recordEvidenceAssessment: {
    denied: 'NOT_FOUND',
    audit: { transitions: 1, run: 'EVIDENCE_AGGREGATE' },
    async arrange() {
      const run = await DemoRun.start(demo);
      const { evidenceId, obligationId } = await run.containment({ submitter: U1 });
      return {
        sender: asUser(U2),
        runId: run.id,
        payload: await run.assessPayload(evidenceId, obligationId),
        privateText: [ASSESSMENT_STATEMENT],
      };
    },
    refusals: [
      {
        title: 'an assessment against stale revisions',
        code: 'DECISION_SUPERSEDED',
        async arrange() {
          const run = await DemoRun.start(demo);
          const { evidenceId, obligationId } = await run.containment({ submitter: U1 });
          const payload = await run.assessPayload(evidenceId, obligationId);
          const stale = {
            ...payload.expectedRevisions,
            obligationRevision: payload.expectedRevisions.obligationRevision - 1,
          };
          return {
            sender: asUser(U2),
            runId: run.id,
            payload: { ...payload, expectedRevisions: stale },
          };
        },
      },
    ],
  },
  requestEvidenceVerification: {
    denied: 'NOT_FOUND',
    audit: { transitions: 1, run: 'EVIDENCE_AGGREGATE' },
    async arrange() {
      const run = await DemoRun.start(demo);
      const { evidenceId, obligationId } = await run.containment({ submitter: U1 });
      return {
        sender: asUser(U2),
        runId: run.id,
        payload: { evidenceId, obligationId, verifierKey: VERIFIER_KEY },
      };
    },
    refusals: [
      {
        title: 'a verification by a verifier the contract does not list',
        code: 'SOURCE_UNAVAILABLE',
        async arrange() {
          const run = await DemoRun.start(demo);
          const { evidenceId, obligationId } = await run.containment({ submitter: U1 });
          return {
            sender: asUser(U2),
            runId: run.id,
            payload: { evidenceId, obligationId, verifierKey: 'adapter:unlisted@1.0.0' },
          };
        },
      },
    ],
  },
  recordQualificationDecision: {
    denied: 'FORBIDDEN',
    notApplicable: {
      s10: 'the decision completes the run, so S9 refuses the retry on a finished run first',
    },
    audit: { transitions: 1, run: 'ARRANGED' },
    async arrange() {
      const run = await DemoRun.start(demo, nextSite());
      await run.readyToDecide();
      return {
        sender: asUser(U3),
        runId: run.id,
        payload: await run.decisionPayload(),
        privateText: [DECISION_RATIONALE],
      };
    },
    refusals: [
      {
        title: 'a decision by the reviewer who gave the independent quality review',
        code: 'SOD_VIOLATION',
        async arrange() {
          const run = await DemoRun.start(demo);
          await run.readyToDecide();
          return { sender: asUser(U2), runId: run.id, payload: await run.decisionPayload() };
        },
      },
      {
        title: 'a decision before the containment obligation is satisfied',
        code: 'OBLIGATION_UNSATISFIED',
        // The `qualification_decision` checkpoint resolves the context before the refusal.
        alsoWrites: ['context.snapshot.recorded'],
        async arrange() {
          const run = await DemoRun.start(demo);
          return { sender: asUser(U3), runId: run.id, payload: await run.decisionPayload() };
        },
      },
    ],
  },
  linkExecutionToIssue: {
    denied: 'NOT_FOUND',
    audit: { transitions: 0, run: 'ARRANGED' },
    async arrange() {
      const run = await DemoRun.start(demo);
      return {
        sender: asUser(U1),
        runId: run.id,
        payload: { runId: run.id, jiraIssueId: QR_101_ISSUE_ID, linkRole: 'ORIGIN_REQUEST' },
      };
    },
    refusals: [
      {
        title: 'a link to an issue the user cannot browse',
        code: 'SOURCE_ACCESS_DENIED',
        async arrange() {
          const run = await DemoRun.start(demo);
          return {
            sender: asUser(U1),
            runId: run.id,
            payload: { runId: run.id, jiraIssueId: '99999', linkRole: 'ORIGIN_REQUEST' },
          };
        },
      },
    ],
  },
};

const runSuite: Suite = {
  api: () => demo.api,
  open: () => Promise.resolve({ site: demo.site, admin: asUser(U1), member: asUser(STRANGER) }),
  tenantOf: () => Promise.resolve(demo.tenantId),
};

type AuditRow = {
  readonly kind: string;
  readonly action: string;
  readonly result: string;
  readonly rejection_stage: string | null;
  readonly error_code: string | null;
};

/** Every audit row the request wrote, of any kind. */
const auditRowsOf = (response: ApiResponse) =>
  tdb.postgres.sql<AuditRow>(
    `SELECT kind, action, result, rejection_stage, error_code
       FROM kernel.audit_events WHERE correlation_id = $1 ORDER BY seq`,
    [response.correlationId],
  );

/** Exactly one `COMMAND` row, and no `REJECTION` row (`ADMIN` rows may accompany it). */
async function succeeded(name: string, response: ApiResponse): Promise<void> {
  expect(response.body.error).toBeUndefined();
  const rows = await auditRowsOf(response);
  expect(rows.filter((r) => r.kind === 'COMMAND' || r.kind === 'REJECTION')).toEqual([
    { kind: 'COMMAND', action: name, result: 'SUCCEEDED', rejection_stage: null, error_code: null },
  ]);
}

/** Exactly one `REJECTION` row, and nothing else. */
async function refused(
  name: string,
  response: ApiResponse,
  stage: PipelineStage,
  code: string,
  alsoWrites: readonly string[] = [],
): Promise<void> {
  expect(response.body.error?.code).toBe(code);
  const written = (await auditRowsOf(response)).filter((r) => !alsoWrites.includes(r.action));
  expect(written).toEqual([
    {
      kind: 'REJECTION',
      action: name,
      result: 'REJECTED',
      rejection_stage: stage,
      error_code: code,
    },
  ]);
}

/** Every account the suites use: none may appear in an audit row. */
const ACCOUNTS: readonly string[] = [ADMIN, MEMBER, ...DEMO_ACCOUNTS];

type CoverageCase = {
  readonly title: string;
  readonly notApplicable: string | undefined;
  run(): Promise<void>;
};

/** An `expected` entry naming a feature flag override no tenant has. */
const absentAggregate = (suite: Suite): Expected => ({
  aggregate: 'feature_flag',
  id: suite.api().ids.next('ffl'),
  revision: 1,
});

type DetailRow = {
  readonly kind: string;
  readonly action: string;
  readonly result: string;
  readonly tenant_id: string;
  readonly principal_type: string;
  readonly principal_ref: string;
  readonly command: string | null;
  readonly execution_id: string | null;
  readonly aggregate_type: string | null;
  readonly aggregate_id: string | null;
  readonly request_hash: string | null;
  readonly event_hash: string;
  readonly payload: unknown;
  readonly payload_schema: string | null;
  readonly before_ref: unknown;
  readonly after_ref: unknown;
  readonly subject_refs: unknown;
  readonly field_errors: unknown;
};

/**
 * What one success's rows say (S02-DR-023, AUD-001): the `COMMAND` row names the tenant, the
 * command, the signed-in user (pseudonymised: the Atlassian account ID never appears), the
 * target run and the request hash, carries a payload under its registered schema, and the
 * `TRANSITION` rows the command declared share its tenant and correlation. No row carries an
 * account ID or any free text the request held.
 */
async function auditDetail(
  name: string,
  response: ApiResponse,
  tenantId: TenantId,
  arranged: Arranged,
  expectation: AuditExpectation,
  actor: string,
  accountIds: readonly string[],
): Promise<void> {
  const rows = await tdb.postgres.sql<DetailRow>(
    `SELECT kind, action, result, tenant_id, principal_type, principal_ref, command, execution_id,
            aggregate_type, aggregate_id, request_hash, event_hash, payload, payload_schema,
            before_ref, after_ref, subject_refs, field_errors
       FROM kernel.audit_events WHERE correlation_id = $1 ORDER BY seq`,
    [response.correlationId],
  );
  const commandRows = rows.filter((r) => r.kind === 'COMMAND');
  expect(commandRows).toHaveLength(1);
  const command = commandRows[0];
  const byStep = expectation.run === 'STEP_SUBJECT';
  const byEvidence = expectation.run === 'EVIDENCE_AGGREGATE';
  const runId = byStep
    ? null
    : expectation.run === 'ARRANGED' || byEvidence
      ? arranged.runId
      : String(response.body.result?.['runId']);
  expect(command).toMatchObject({
    action: name,
    command: name,
    result: 'SUCCEEDED',
    tenant_id: tenantId,
    principal_type: 'USER',
    ...(runId === null ? {} : { execution_id: runId }),
  });
  if (byStep) {
    expect(command?.subject_refs).toEqual([{ type: 'step', id: arranged.payload['stepId'] }]);
    expect(rows.find((r) => r.action === 'approval.decided')?.execution_id).toBe(arranged.runId);
  }
  if (byEvidence) {
    expect(command).toMatchObject({
      execution_id: arranged.runId,
      aggregate_type: 'evidence',
      aggregate_id: arranged.payload['evidenceId'],
    });
    expect(rows.find((r) => r.kind === 'TRANSITION')?.execution_id).toBe(arranged.runId);
  }
  expect(command?.request_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(rows.filter((r) => r.kind === 'TRANSITION').length).toBeGreaterThanOrEqual(
    expectation.transitions,
  );
  for (const row of rows) {
    expect(row.tenant_id).toBe(tenantId);
    expect(row.principal_type).toBe('USER');
    expect(row.event_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(row.payload === null).toBe(row.payload_schema === null);
  }
  // The actor is the signed-in user, named by `principal_ref`. The COMMAND row's payload and
  // refs carry ids and enum values only; a decision's TRANSITION row pins its basis, which names
  // the decider (NFR-AUD-007), so the account check stops at the COMMAND row.
  expect(command?.principal_ref).toBe(actor);
  const named = JSON.stringify([command?.payload, command?.subject_refs, command?.field_errors]);
  for (const account of accountIds) expect(named).not.toContain(account);
  // No row, of any kind, holds free text the request carried.
  const written = JSON.stringify(
    rows.map((r) => [r.payload, r.before_ref, r.after_ref, r.subject_refs, r.field_errors]),
  );
  for (const text of arranged.privateText ?? []) expect(written).not.toContain(text);
}

function coverage(name: string, fixture: Fixture, suite: Suite): CoverageCase[] {
  const opened = async () => {
    const world = await suite.open();
    return { world, arranged: await fixture.arrange(world) };
  };
  const send = (
    world: World,
    arranged: Arranged,
    extra: Record<string, unknown> = {},
  ): Promise<ApiResponse> =>
    suite.api().command(arranged.sender ?? world.admin, name, arranged.payload, {
      ...(arranged.expected === undefined ? {} : { expected: arranged.expected }),
      ...extra,
    });
  const check = (
    title: string,
    notApplicable: string | undefined,
    run: () => Promise<void>,
  ): CoverageCase => ({ title, notApplicable, run });

  const cases = [
    check('a success writes exactly one COMMAND row', undefined, async () => {
      const { world, arranged } = await opened();
      await succeeded(name, await send(world, arranged));
    }),
    check('an S3 envelope refusal writes exactly one REJECTION row', undefined, async () => {
      const { world, arranged } = await opened();
      const sent = await send(world, arranged, { idempotencyKey: 'short' });
      await refused(name, sent, 'S3', 'VALIDATION_FAILED');
    }),
    check('an S4 payload refusal writes exactly one REJECTION row', undefined, async () => {
      const { world, arranged } = await opened();
      const payload = { ...arranged.payload, coverageProbe: 'unexpected' };
      await refused(name, await send(world, { ...arranged, payload }), 'S4', 'VALIDATION_FAILED');
    }),
    check(
      'an S6 flag refusal writes exactly one REJECTION row',
      fixture.flag === undefined ? 'the command is not gated by a flag' : undefined,
      async () => {
        const { world, arranged } = await opened();
        const flag = fixture.flag ?? '';
        suite.api().flags.set(flag, false, await suite.tenantOf(world));
        await refused(name, await send(world, arranged), 'S6', 'PRECONDITION_FAILED');
      },
    ),
    check(
      'an S9 denial writes exactly one REJECTION row',
      fixture.authenticatedOnly === true
        ? 'AUTHENTICATED_ONLY: the command checks no permission at S9'
        : undefined,
      async () => {
        const { world, arranged } = await opened();
        const sent = await send(world, { ...arranged, sender: world.member });
        await refused(name, sent, 'S9', fixture.denied ?? 'FORBIDDEN');
      },
    ),
    check(
      'an S10 key reuse writes exactly one REJECTION row',
      fixture.notApplicable?.s10,
      async () => {
        const { world, arranged } = await opened();
        const idempotencyKey = `coverage-reuse-${suite.api().ids.next('cor').slice(4)}`;
        await succeeded(name, await send(world, arranged, { idempotencyKey }));
        const expected = [...(arranged.expected ?? []), absentAggregate(suite)];
        const reused = await send(world, arranged, { idempotencyKey, expected });
        await refused(name, reused, 'S10', 'IDEMPOTENCY_KEY_REUSED');
      },
    ),
    check(
      'an S11 refusal for a missing aggregate writes exactly one REJECTION row',
      undefined,
      async () => {
        const { world, arranged } = await opened();
        const expected = [...(arranged.expected ?? []), absentAggregate(suite)];
        await refused(name, await send(world, arranged, { expected }), 'S11', 'NOT_FOUND');
      },
    ),
  ];
  const { audit } = fixture;
  if (audit !== undefined) {
    cases.push(
      check(
        'a success names the tenant, the actor and the target, and leaks no private text',
        undefined,
        async () => {
          const { world, arranged } = await opened();
          const response = await send(world, arranged);
          await succeeded(name, response);
          await auditDetail(
            name,
            response,
            await suite.tenantOf(world),
            arranged,
            audit,
            (arranged.sender ?? world.admin).accountId,
            ACCOUNTS,
          );
        },
      ),
    );
  }
  for (const refusal of fixture.refusals ?? []) {
    cases.push(
      check(`${refusal.title} writes exactly one REJECTION row`, undefined, async () => {
        const world = await suite.open();
        const arranged = await refusal.arrange(world);
        const sent = await send(world, arranged);
        await refused(name, sent, refusal.stage ?? 'S12', refusal.code, refusal.alsoWrites);
      }),
    );
  }
  return cases;
}

describe('registry-wide audit coverage (S02-AC-018, S02-AC-019 part)', () => {
  it('has a fixture for every command the api process registers, and no other', () => {
    const named = [...Object.keys(fixtures), ...Object.keys(runFixtures)];
    expect(uncoveredCommands(demo.api.commands, named)).toEqual([]);
    expect(named.filter((name) => demo.api.commands.get(name) === undefined)).toEqual([]);
    // The administration harness registers the same commands, less the run path.
    expect(uncoveredCommands(api.commands, Object.keys(fixtures))).toEqual([]);
  });

  it('declares each command’s AUTHENTICATED_ONLY permission and flag gate as registered', () => {
    const all = { ...fixtures, ...runFixtures };
    const declared = Object.entries(all).map(([name, f]) => [
      name,
      f.authenticatedOnly === true,
      f.flag,
    ]);
    const registered = Object.keys(all).map((name) => {
      const definition = demo.api.commands.get(name);
      return [
        name,
        definition !== undefined && isAuthenticatedOnly(definition.permission),
        definition?.flag,
      ];
    });
    expect(declared).toEqual(registered);
  });

  for (const [name, fixture] of Object.entries(fixtures)) {
    describe(`command ${name}`, () => {
      for (const c of coverage(name, fixture, administrationSuite)) {
        const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
        it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
      }
    });
  }
});

describe('run-path audit coverage (S02-AC-018, S02-AC-019 part; S10-S13, S15 commands)', () => {
  for (const [name, fixture] of Object.entries(runFixtures)) {
    describe(`command ${name}`, () => {
      for (const c of coverage(name, fixture, runSuite)) {
        const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
        it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
      }
    });
  }
});

describe('audit payload catalog cross-check (S02-AC-019 part, S02-DR-077)', () => {
  it('registers a payload schema for every command declaring one', () => {
    const keys = demo.api.payloads.entries().map(([key]) => key);
    const declaring = demo.api.commands
      .names()
      .filter((name) => api.commands.get(name)?.auditPayload !== undefined);
    expect(declaring.filter((name) => !keys.some((key) => key.startsWith(`${name}@`)))).toEqual([]);
    expect(keys.length).toBeGreaterThan(0);
  });

  it('finds no RESTRICTED field in any registered audit payload schema', () => {
    expect(restrictedAuditPayloadFields(demo.api.payloads, loadDataCatalog())).toEqual([]);
  });
});
