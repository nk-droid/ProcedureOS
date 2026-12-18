import {
  IAM_EVENTS,
  TENANCY_EVENTS,
  assertAllowed,
  buildEventRegistry,
} from '@procedureos/contracts';
import type {
  AuditEventId,
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  ContinuationRef,
  CorrelationId,
  ExecutionFacts,
  PermissionKey,
  Principal,
  ResourceRef,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import {
  AuditPayloadRegistry,
  CommandDefinitionError,
  CommandRegistry,
  CursorCodec,
  KernelAuditReader,
  KernelAuditWriter,
  KernelOutboxWriter,
  QueryRegistry,
  Secret,
  StageRejection,
  UlidGenerator,
  defineCommand,
  runPreflight,
} from '@procedureos/kernel';
import type { AnyCommandDefinition, CursorKey } from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeFlagReader,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkRegistrationConformance, composeAuthorization } from '../../src/composition/iam.js';
import { CompositionError } from '../../src/composition/ports.js';
import {
  IamAuthorizationService,
  IdentityDirectory,
  PolicyStore,
  authzAuditFragment,
  sodEngine,
} from '../../src/modules/iam/index.js';
import type { SodEvaluator } from '../../src/modules/iam/index.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import { CONTINUATION_MAX_AGE_MS } from '../../src/modules/iam/domain/evaluator/principal-gate.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/**
 * T03-021, INV-04: controlled work is authorized for users only; agents and apps are refused, jobs
 * only continue a user's audited decision, and the process refuses nonconforming registrations
 * (S03-AC-020, S03-AC-021, S03-AC-029; S03-DR-043/044/051).
 */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = 'user:557058:admin';
const U = '557058:u';
const OTHER = '557058:other';
const VALID_FROM = '2026-01-01T00:00:00.000Z';
const CURSOR_KEY: CursorKey = { kid: 'k1', key: new Uint8Array(32).fill(5) };

const handler = () => Promise.reject(new Error('handlers do not run in this suite'));
const noResource = () => Promise.resolve(null);
const command = (name: string, permission: PermissionKey) =>
  defineCommand({
    name,
    payload: z.object({}).strict(),
    result: z.object({}),
    permission,
    resource: noResource,
    handler,
  });
/** The controlled commands this suite registers, as a module would. */
const COMMANDS = new CommandRegistry()
  .register(command('approveMigration', 'migration.approve'))
  .register(command('publishVersion', 'procedure.publish'))
  .seal();

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let writer: KernelAuditWriter;
let reader: KernelAuditReader;
let authz: Pick<AuthorizationService, 'authorize'>;

const ctxOf = (
  principal: Principal = { type: 'USER', accountId: U },
  correlationId: CorrelationId = ids.next('cor'),
): TrustedContext => trustedContext({ tenantId, principal, correlationId });

const agentOf = (accountId: string): Principal => ({
  type: 'AGENT_ON_BEHALF_OF_USER',
  accountId,
  agent: 'ROVO',
  toolKey: 'migration.approve',
});

async function provision(): Promise<TenantId> {
  const resolver = new TenancyTenantResolver({
    db: tdb.db,
    ids,
    outbox,
    clock,
    appId: FIT_TEST.appId,
    environment: 'development',
    dataRegion: 'aws:us-west-2',
  });
  const base = trustedContext();
  const context: Omit<TrustedContext, 'tenantId'> = {
    workspace: 'LIVE',
    installationId: FIT_TEST.installationId,
    cloudId: 'cloud-a',
    environment: base.environment,
    principal: base.principal,
    surface: base.surface,
    tokens: base.tokens,
    correlationId: ids.next('cor'),
    locale: base.locale,
    timezone: base.timezone,
    receivedAt: base.receivedAt,
  };
  const tenant = await resolver.resolve(
    {
      cloudId: 'cloud-a',
      environmentId: FIT_TEST.environmentId,
      installationId: FIT_TEST.installationId,
    },
    { context, appId: FIT_TEST.appId, moduleType: 'jira:globalPage' },
  );
  if (tenant === null) throw new Error('no tenant provisioned');
  return tenant;
}

async function addUser(accountId: string): Promise<void> {
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status)
     VALUES ($1, $2, 'atlassian', 'ACTIVE')`,
    [tenantId, accountId],
  );
}

/** Assigns a role at tenant scope and bumps the policy version. */
async function assign(role: string, accountId: string): Promise<void> {
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       scope_kind, scope_id, valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, 'USER', $3, 'TENANT', NULL, $4, $5, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $6`,
    [ids.next('rmb'), tenantId, accountId, VALID_FROM, ADMIN, role],
  );
  await tdb.db.withTenantTx(ctxOf(), {}, (tx) =>
    bumpPolicyVersion(
      tx,
      { ids, outbox },
      {
        tenantId,
        cause: 'MEMBER_CHANGED',
        command: 'assignRole',
        correlationId: ids.next('cor'),
        createdBy: ADMIN,
        now: clock.now(),
      },
    ),
  );
}

const loaded = () => ({ loadedAt: clock.now(), loadedBy: 'test' });
const execution = (): ExecutionFacts => ({
  runId: ids.next('run'),
  procedureId: ids.next('prc'),
  versionId: 'prv_1',
  requesterAccountId: OTHER,
  initiatorAccountId: OTHER,
  ownerAccountIds: [],
  participantAccountIds: [],
  procedureOwnerAccountIds: [],
  policies: {},
});

type Target = { readonly ref: ResourceRef; readonly facts: AuthzFacts };

const PLAN_ID = 'mpl_1';
const migrationPlan = (): Target => ({
  ref: { kind: 'MIGRATION_PLAN', id: PLAN_ID },
  facts: {
    kind: 'MIGRATION_PLAN',
    planId: PLAN_ID,
    plannedByAccountId: OTHER,
    secondReviewRequired: true,
    execution: execution(),
    ...loaded(),
  },
});
const procedureVersion = (): Target => ({
  ref: { kind: 'PROCEDURE_VERSION', id: 'prv_1' },
  facts: {
    kind: 'PROCEDURE_VERSION',
    procedureId: ids.next('prc'),
    versionId: 'prv_1',
    ownerAccountIds: [],
    draftAuthorAccountIds: [OTHER],
    reviews: [],
    policies: {},
    ...loaded(),
  },
});
const TARGETS: Readonly<Record<string, () => Target>> = {
  'migration.approve': migrationPlan,
  'procedure.publish': procedureVersion,
};

/** S9 inside the command's transaction, as the kernel runs it. */
function authorizeIn(
  ctx: TrustedContext,
  permission: PermissionKey,
  target: Target,
  service: Pick<AuthorizationService, 'authorize'> = authz,
  controlled = true,
): Promise<AuthzDecision> {
  return tdb.db.withTenantTx(ctx, {}, (tx) =>
    service.authorize(ctx, permission, target.ref, target.facts, { tx, controlled }),
  );
}

/**
 * The user approves the migration plan as the pipeline does it: S9 allows, then the kernel's
 * `COMMAND` row records the decision in the same transaction.
 */
async function approveAsUser(
  name = 'approveMigration',
  permission: PermissionKey = 'migration.approve',
): Promise<{ readonly auditEventId: AuditEventId; readonly correlationId: CorrelationId }> {
  const ctx = ctxOf();
  const target = TARGETS[permission]?.();
  if (target === undefined) throw new Error(`no target for ${permission}`);
  return tdb.db.withTenantTx(ctx, {}, async (tx) => {
    const decision = await authz.authorize(ctx, permission, target.ref, target.facts, {
      tx,
      controlled: true,
    });
    if (!decision.allowed) throw new Error(`the user may not ${permission}`);
    const auditEventId = await writer.appendCommand(tx, {
      action: name,
      commandId: ids.next('cor').slice(4),
      controlled: true,
      authz: {
        evaluatedPrincipal: decision.evaluatedPrincipal,
        policyVersionId: decision.policyVersionId,
        reasons: decision.reasons,
      },
    });
    return { auditEventId, correlationId: ctx.correlationId };
  });
}

/** The worker's context for a job, naming the continuation it carries out. */
const jobCtx = (continuationOf?: ContinuationRef, onBehalfOf = U): TrustedContext =>
  trustedContext({
    tenantId,
    principal: { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf },
    surface: 'WORKER',
    tokens: { user: false, app: true },
    correlationId: continuationOf?.correlationId ?? ids.next('cor'),
    ...(continuationOf === undefined ? {} : { continuationOf }),
  });

const runJob = (continuationOf?: ContinuationRef, onBehalfOf = U) =>
  authorizeIn(jobCtx(continuationOf, onBehalfOf), 'migration.approve', migrationPlan());

const outcome = (d: AuthzDecision) => [d.allowed, d.code ?? null, d.reasons];
const INVALID = [false, 'FORBIDDEN', ['CONTINUATION_INVALID']];

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  clock = new FixedClock('2026-12-11T09:00:00.000Z');
  tenantId = await provision();
  writer = new KernelAuditWriter({
    clock,
    ids,
    payloads: new AuditPayloadRegistry(),
    strictPayloads: true,
  });
  reader = new KernelAuditReader({
    cursors: new CursorCodec(new Secret<readonly CursorKey[]>([CURSOR_KEY]), clock),
  });
  authz = composeAuthorization({
    db: tdb.db,
    clock,
    continuations: { audit: reader, commands: COMMANDS },
  }).authz;
  await addUser(U);
  await assign('PUBLISHER_CONTROL_OWNER', U);
});

describe('agents never make controlled decisions (S03-AC-020, S03-DR-043)', () => {
  it('refuses the agent what the user may do, and the audit names the agent', async () => {
    const byUser = await authorizeIn(ctxOf(), 'migration.approve', migrationPlan());
    expect(outcome(byUser)).toEqual([true, null, ['GRANT_VIA_ROLE']]);

    const agentCtx = ctxOf(agentOf(U));
    const byAgent = await authorizeIn(agentCtx, 'migration.approve', migrationPlan());
    expect(outcome(byAgent)).toEqual([false, 'FORBIDDEN', ['AGENT_CONTROLLED_ACTION']]);
    expect(authzAuditFragment(byAgent)).toMatchObject({
      decision: 'DENY',
      principalType: 'AGENT_ON_BEHALF_OF_USER',
      reasons: ['AGENT_CONTROLLED_ACTION'],
    });

    // The pipeline refuses the agent at S5 already and records the rejection under its principal.
    const rejection: unknown = await runPreflight({
      registry: COMMANDS,
      routeName: 'approveMigration',
      body: {
        command: 'approveMigration',
        schemaVersion: '1',
        commandId: ids.next('cor').slice(4),
        idempotencyKey: 'approve-0001',
        payload: {},
      },
      ctx: agentCtx,
      flags: new FakeFlagReader(),
    }).catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(StageRejection);
    expect(rejection).toMatchObject({
      stage: 'S5',
      code: 'FORBIDDEN',
      reason: 'CONTROLLED_REQUIRES_USER',
    });
    await tdb.db.withTenantTx(agentCtx, {}, (tx) =>
      writer.appendRejection(tx, {
        action: 'approveMigration',
        stage: 'S5',
        errorCode: 'FORBIDDEN',
      }),
    );
    const audit = await tdb.db.withReadTx(agentCtx, (tx) =>
      reader.byCorrelation(tx, agentCtx.correlationId),
    );
    expect(audit.items.map((e) => [e.kind, e.result, e.principal.type, e.principal.ref])).toEqual([
      ['REJECTION', 'REJECTED', 'AGENT_ON_BEHALF_OF_USER', U],
    ]);
  });
});

describe('apps never make controlled decisions (S03-AC-021, S03-DR-044)', () => {
  const app: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };

  it('refuses a scheduled app a controlled command and allows its registered work', async () => {
    const approve = await authorizeIn(ctxOf(app), 'migration.approve', migrationPlan());
    expect(outcome(approve)).toEqual([false, 'FORBIDDEN', ['PRINCIPAL_TYPE_NOT_PERMITTED']]);
    const refresh = await authz.authorize(ctxOf(app), 'source.refresh', {
      kind: 'SOURCE',
      id: 'src_1',
    });
    expect([refresh.allowed, refresh.evaluatedPrincipal]).toEqual([
      true,
      'app:SCHEDULED_RECONCILIATION',
    ]);
  });

  it('refuses it content for display and allows version-metadata detection', () => {
    expect(() => assertAllowed('APP', 'READ_CONTENT_FOR_DISPLAY', 'APP')).toThrow(
      /principal policy denies APP READ_CONTENT_FOR_DISPLAY as APP/,
    );
    expect(assertAllowed('APP', 'DETECT_SOURCE_VERSION_METADATA', 'APP')).toMatchObject({
      restriction: 'VERSION_METADATA_ONLY',
    });
  });
});

describe('registrations and the controlled path (S03-AC-029, S03-DR-051)', () => {
  it('refuses to start when a controlled command allows APP or a permission is missing', () => {
    const publish = command('publishAsApp', 'procedure.publish');
    // `defineCommand` refuses this itself; a definition frozen by hand still reaches the scan.
    const forged: AnyCommandDefinition = Object.freeze({
      ...publish,
      allowedPrincipals: ['USER', 'APP'] as const,
    });
    expect(() => {
      checkRegistrationConformance({
        commands: new CommandRegistry().register(forged).seal(),
        queries: new QueryRegistry().seal(),
      });
    }).toThrow(
      new CompositionError(
        '1 registration(s) break the principal policy (S03-DR-051): ' +
          'command publishAsApp allows APP, which CONTROLLED_COMMAND makes DENIED',
      ),
    );
    // A missing permission never gets that far: the kernel refuses the definition.
    expect(() =>
      defineCommand({
        name: 'unguarded',
        payload: z.object({}).strict(),
        result: z.object({}),
        permission: undefined as never,
        handler,
      }),
    ).toThrow(CommandDefinitionError);
    expect(() => {
      checkRegistrationConformance({ commands: COMMANDS, queries: new QueryRegistry().seal() });
    }).not.toThrow();
  });

  it('authorizes every registered controlled command with SoD, for users only', async () => {
    const sodCalls: PermissionKey[] = [];
    const spy: SodEvaluator = (input) => {
      sodCalls.push(input.permission);
      return sodEngine(input);
    };
    const service = new IamAuthorizationService({
      db: tdb.db,
      clock,
      policies: new PolicyStore({ clock }),
      directory: new IdentityDirectory({ clock }),
      sod: spy,
    });
    const controlled = COMMANDS.describe().filter((d) => d.controlled);
    expect(controlled.map((d) => d.name)).toEqual(['approveMigration', 'publishVersion']);
    for (const definition of controlled) {
      const permission = definition.permission as PermissionKey;
      const target = TARGETS[permission]?.();
      if (target === undefined) throw new Error(`no target for ${permission}`);
      const byUser = await authorizeIn(ctxOf(), permission, target, service, definition.controlled);
      expect(byUser.allowed).toBe(true);
      expect(byUser.trace?.sod.length).toBeGreaterThan(0);
      for (const principal of [agentOf(U), { type: 'APP', reason: 'LIFECYCLE' } as const]) {
        const denied = await authorizeIn(ctxOf(principal), permission, target, service);
        expect(denied.allowed).toBe(false);
      }
    }
    // SoD ran for each user decision and never for a principal the gate refused.
    expect(sodCalls).toEqual(['migration.approve', 'procedure.publish']);
  });
});

describe('jobs continue audited user decisions only (S03-DR-044, P-15)', () => {
  it('allows a job whose continuation names the user command in the audit', async () => {
    const origin = await approveAsUser();
    const ref: ContinuationRef = { command: 'applyMigration', ...origin };
    const decision = await runJob(ref);
    expect(outcome(decision)).toEqual([true, null, []]);
    expect(decision.evaluatedPrincipal).toBe(`job:applyMigration:for:${U}`);
    expect(decision.trace).toMatchObject({
      principalType: 'SYSTEM_JOB',
      onBehalfOfAccountId: U,
      controlled: true,
    });
  });

  it('refuses a continuation more than 24 h after the decision', async () => {
    const ref: ContinuationRef = { command: 'applyMigration', ...(await approveAsUser()) };
    clock.advance(CONTINUATION_MAX_AGE_MS);
    expect((await runJob(ref)).allowed).toBe(true);
    clock.advance(1);
    expect(outcome(await runJob(ref))).toEqual(INVALID);
  });

  it('refuses an unknown continuation key', async () => {
    const origin = await approveAsUser();
    expect(outcome(await runJob({ command: 'applyEverything', ...origin }))).toEqual(INVALID);
  });

  it('refuses a continuation whose originating command is not in the audit', async () => {
    const { correlationId } = await approveAsUser();
    const missing = ids.nextAt('aud', clock.now());
    expect(
      outcome(await runJob({ command: 'applyMigration', auditEventId: missing, correlationId })),
    ).toEqual(INVALID);
    const elsewhere = ids.next('cor');
    const { auditEventId } = await approveAsUser();
    expect(
      outcome(await runJob({ command: 'applyMigration', auditEventId, correlationId: elsewhere })),
    ).toEqual(INVALID);
  });

  it('refuses a job citing another decision, for another user, or without a continuation', async () => {
    // The user published a version; that decision does not authorize applying a migration.
    const published = await approveAsUser('publishVersion', 'procedure.publish');
    expect(outcome(await runJob({ command: 'applyMigration', ...published }))).toEqual(INVALID);
    const approved = await approveAsUser();
    const ref: ContinuationRef = { command: 'applyMigration', ...approved };
    expect(outcome(await runJob(ref, OTHER))).toEqual(INVALID);
    expect(outcome(await runJob())).toEqual(INVALID);
  });
});
