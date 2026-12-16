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
import { startAdministrationApi } from './support/administration-api.js';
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
});

afterAll(async () => {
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
};

type Fixture = {
  /** As registered: `AUTHENTICATED_ONLY` commands check no permission at S9. */
  readonly authenticatedOnly?: true;
  /** As registered: the flag S6 gates the command by. */
  readonly flag?: string;
  /** The world's member is refused at S9 with this code. Default `FORBIDDEN`. */
  readonly denied?: 'FORBIDDEN' | 'NOT_FOUND';
  arrange(world: World): Promise<Arranged>;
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
): Promise<void> {
  expect(response.body.error?.code).toBe(code);
  expect(await auditRowsOf(response)).toEqual([
    {
      kind: 'REJECTION',
      action: name,
      result: 'REJECTED',
      rejection_stage: stage,
      error_code: code,
    },
  ]);
}

type CoverageCase = {
  readonly title: string;
  readonly notApplicable: string | undefined;
  run(): Promise<void>;
};

/** An `expected` entry naming a feature flag override no tenant has. */
const absentAggregate = (): Expected => ({
  aggregate: 'feature_flag',
  id: api.ids.next('ffl'),
  revision: 1,
});

function coverage(name: string, fixture: Fixture): CoverageCase[] {
  const opened = async () => {
    const world = freshWorld();
    return { world, arranged: await fixture.arrange(world) };
  };
  const send = (
    caller: Caller,
    arranged: Arranged,
    extra: Record<string, unknown> = {},
  ): Promise<ApiResponse> =>
    api.command(caller, name, arranged.payload, {
      ...(arranged.expected === undefined ? {} : { expected: arranged.expected }),
      ...extra,
    });
  const check = (
    title: string,
    notApplicable: string | undefined,
    run: () => Promise<void>,
  ): CoverageCase => ({ title, notApplicable, run });

  return [
    check('a success writes exactly one COMMAND row', undefined, async () => {
      const { world, arranged } = await opened();
      await succeeded(name, await send(world.admin, arranged));
    }),
    check('an S3 envelope refusal writes exactly one REJECTION row', undefined, async () => {
      const { world, arranged } = await opened();
      const sent = await send(world.admin, arranged, { idempotencyKey: 'short' });
      await refused(name, sent, 'S3', 'VALIDATION_FAILED');
    }),
    check('an S4 payload refusal writes exactly one REJECTION row', undefined, async () => {
      const { world, arranged } = await opened();
      const payload = { ...arranged.payload, coverageProbe: 'unexpected' };
      await refused(
        name,
        await send(world.admin, { ...arranged, payload }),
        'S4',
        'VALIDATION_FAILED',
      );
    }),
    check(
      'an S6 flag refusal writes exactly one REJECTION row',
      fixture.flag === undefined ? 'the command is not gated by a flag' : undefined,
      async () => {
        const { world, arranged } = await opened();
        const flag = fixture.flag ?? '';
        api.flags.set(flag, false, await api.tenantOf(world.site));
        await refused(name, await send(world.admin, arranged), 'S6', 'PRECONDITION_FAILED');
      },
    ),
    check(
      'an S9 denial writes exactly one REJECTION row',
      fixture.authenticatedOnly === true
        ? 'AUTHENTICATED_ONLY: the command checks no permission at S9'
        : undefined,
      async () => {
        const { world, arranged } = await opened();
        const sent = await send(world.member, arranged);
        await refused(name, sent, 'S9', fixture.denied ?? 'FORBIDDEN');
      },
    ),
    check('an S10 key reuse writes exactly one REJECTION row', undefined, async () => {
      const { world, arranged } = await opened();
      const idempotencyKey = `coverage-reuse-${api.ids.next('cor').slice(4)}`;
      await succeeded(name, await send(world.admin, arranged, { idempotencyKey }));
      const expected = [...(arranged.expected ?? []), absentAggregate()];
      const reused = await send(world.admin, arranged, { idempotencyKey, expected });
      await refused(name, reused, 'S10', 'IDEMPOTENCY_KEY_REUSED');
    }),
    check(
      'an S11 refusal for a missing aggregate writes exactly one REJECTION row',
      undefined,
      async () => {
        const { world, arranged } = await opened();
        const expected = [...(arranged.expected ?? []), absentAggregate()];
        await refused(name, await send(world.admin, arranged, { expected }), 'S11', 'NOT_FOUND');
      },
    ),
  ];
}

describe('registry-wide audit coverage (S02-AC-018, S02-AC-019 part)', () => {
  it('has a fixture for every command the api process registers, and no other', () => {
    expect(uncoveredCommands(api.commands, Object.keys(fixtures))).toEqual([]);
    expect(Object.keys(fixtures).filter((name) => api.commands.get(name) === undefined)).toEqual(
      [],
    );
  });

  it('declares each command’s AUTHENTICATED_ONLY permission and flag gate as registered', () => {
    const declared = Object.entries(fixtures).map(([name, f]) => [
      name,
      f.authenticatedOnly === true,
      f.flag,
    ]);
    const registered = Object.keys(fixtures).map((name) => {
      const definition = api.commands.get(name);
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
      for (const c of coverage(name, fixture)) {
        const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
        it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
      }
    });
  }
});

describe('audit payload catalog cross-check (S02-AC-019 part, S02-DR-077)', () => {
  it('registers a payload schema for every command declaring one', () => {
    const keys = api.payloads.entries().map(([key]) => key);
    const declaring = api.commands
      .names()
      .filter((name) => api.commands.get(name)?.auditPayload !== undefined);
    expect(declaring.filter((name) => !keys.some((key) => key.startsWith(`${name}@`)))).toEqual([]);
    expect(keys.length).toBeGreaterThan(0);
  });

  it('finds no RESTRICTED field in any registered audit payload schema', () => {
    expect(restrictedAuditPayloadFields(api.payloads, loadDataCatalog())).toEqual([]);
  });
});
