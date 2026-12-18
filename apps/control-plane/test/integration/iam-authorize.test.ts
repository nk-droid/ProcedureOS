import { setTimeout as sleep } from 'node:timers/promises';
import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  AuthzFacts,
  PermissionKey,
  Principal,
  ResourceRef,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator } from '@procedureos/kernel';
import {
  FIT_TEST,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IamAuthorizationService } from '../../src/modules/iam/app/authorization-service.js';
import type { AuthzDecisionEvent } from '../../src/modules/iam/app/authorization-service.js';
import {
  GroupsUnavailableError,
  IdentityDirectory,
} from '../../src/modules/iam/app/identity-directory.js';
import { PolicyStore } from '../../src/modules/iam/app/policy-store.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/** T03-010: `authorize` over the stored policy (S03 design §5.3, S03-DR-041/048). */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = 'user:557058:admin';
const U = '557058:u';
const VALID_FROM = '2026-01-01T00:00:00.000Z';

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let policies: PolicyStore;
let events: AuthzDecisionEvent[];
let service: IamAuthorizationService;

const ctxOf = (principal: Principal = { type: 'USER', accountId: U }): TrustedContext =>
  trustedContext({ tenantId, principal, correlationId: ids.next('cor') });

const inTenant = <T>(fn: (tx: Tx) => Promise<T>) => tdb.db.withTenantTx(ctxOf(), {}, fn);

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

async function addUser(
  accountId: string,
  options: { status?: string; accountType?: string; groups?: string[]; syncedAgoMs?: number } = {},
): Promise<void> {
  const groups =
    options.groups === undefined
      ? null
      : JSON.stringify({
          groupIds: options.groups,
          syncedAt: new Date(Date.parse(clock.now()) - (options.syncedAgoMs ?? 0)).toISOString(),
          truncated: false,
          source: 'GATEWAY',
        });
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status, group_memberships)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, account_id) DO UPDATE
       SET account_type = EXCLUDED.account_type, status = EXCLUDED.status,
           group_memberships = EXCLUDED.group_memberships`,
    [tenantId, accountId, options.accountType ?? 'atlassian', options.status ?? 'ACTIVE', groups],
  );
}

function bump(): Promise<unknown> {
  return inTenant((tx) =>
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

/** Inserts a membership; `bumped: false` leaves the policy version behind (drift). */
async function assign(
  role: string,
  member: { user?: string; group?: string; procedure?: string },
  bumped = true,
): Promise<string> {
  const id = ids.next('rmb');
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       scope_kind, scope_id, valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, $3, $4, $5, $6, $7, $8, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $9`,
    [
      id,
      tenantId,
      member.group === undefined ? 'USER' : 'GROUP',
      member.group ?? member.user ?? U,
      member.procedure === undefined ? 'TENANT' : 'PROCEDURE',
      member.procedure ?? null,
      VALID_FROM,
      ADMIN,
      role,
    ],
  );
  if (bumped) await bump();
  return id;
}

async function revoke(memberId: string): Promise<void> {
  await tdb.postgres.sql(
    `UPDATE public.role_members SET status = 'REVOKED', revoked_at = now(), revoked_by = $2
      WHERE id = $1`,
    [memberId, ADMIN],
  );
  await bump();
}

const loaded = () => ({ loadedAt: clock.now(), loadedBy: 'test' });
const procedureFacts = (procedureId: string): AuthzFacts => ({
  kind: 'PROCEDURE',
  procedureId,
  ownerAccountIds: [],
  ...loaded(),
});
const versionFacts = (procedureId: string): AuthzFacts => ({
  kind: 'PROCEDURE_VERSION',
  procedureId,
  versionId: 'prv_1',
  ownerAccountIds: [],
  draftAuthorAccountIds: [],
  reviews: [],
  policies: {},
  ...loaded(),
});

/** Outside any transaction: the service opens a read transaction and uses the cached policy. */
const check = (
  permission: PermissionKey,
  resource: ResourceRef,
  facts?: AuthzFacts,
  ctx = ctxOf(),
) => service.authorize(ctx, permission, resource, facts);

/** Inside a command transaction, as the kernel's S9 does. */
const checkIn = (
  permission: PermissionKey,
  resource: ResourceRef,
  facts: AuthzFacts | undefined,
  controlled: boolean,
  ctx = ctxOf(),
) => inTenant((tx) => service.authorize(ctx, permission, resource, facts, { tx, controlled }));

/** A promise the test resolves when it chooses. */
function gate(): { held: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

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
  policies = new PolicyStore({ clock });
  events = [];
  service = new IamAuthorizationService({
    db: tdb.db,
    clock,
    policies,
    directory: new IdentityDirectory({ clock }),
    sod: () => [],
    onDecision: (event) => events.push(event),
  });
  await addUser(U);
});

describe('grants over the stored policy', () => {
  it('follows assignment and revocation (S03-AC-010)', async () => {
    const prc = ids.next('prc');
    const res: ResourceRef = { kind: 'PROCEDURE', id: prc };
    const first = await check('procedure.author', res, procedureFacts(prc));
    expect([first.allowed, first.reasons]).toEqual([false, ['NO_GRANT']]);

    const member = await assign('PROCEDURE_AUTHOR', { user: U });
    // A non-controlled check may use the policy it loaded up to 5 s ago.
    expect((await check('procedure.author', res, procedureFacts(prc))).allowed).toBe(false);
    clock.advance(5_001);
    const granted = await check('procedure.author', res, procedureFacts(prc));
    expect([granted.allowed, granted.reasons]).toEqual([true, ['GRANT_VIA_ROLE']]);

    await revoke(member);
    // A controlled check reads the current version in the command transaction.
    expect((await checkIn('procedure.author', res, procedureFacts(prc), true)).allowed).toBe(false);
    clock.advance(5_001);
    expect((await check('procedure.author', res, procedureFacts(prc))).allowed).toBe(false);
  });

  it('names the policy version it evaluated', async () => {
    await assign('ORG_ADMIN', { user: U });
    const [row] = await tdb.postgres.sql<{ id: string }>(
      'SELECT current_policy_version_id AS id FROM public.tenants WHERE id = $1',
      [tenantId],
    );
    const decision = await check('roles.manage', { kind: 'TENANT', id: tenantId });
    expect([decision.allowed, decision.policyVersionId]).toEqual([true, row?.id]);
    expect(decision.evaluatedPrincipal).toBe(`user:${U}`);
  });

  it('limits procedure-scoped grants to that procedure (S03-AC-027)', async () => {
    const [a, b] = [ids.next('prc'), ids.next('prc')];
    await assign('PROCEDURE_OWNER', { user: U, procedure: a });
    const change = (procedureId: string): AuthzFacts => ({
      kind: 'CHANGE_REVIEW',
      id: 'chr_1',
      procedureIds: [procedureId],
      ownerAccountIds: [U],
      secondReviewRequired: false,
      ...loaded(),
    });
    const classify = (procedureId: string) =>
      checkIn(
        'change.classify',
        { kind: 'CHANGE_REVIEW', id: 'chr_1' },
        change(procedureId),
        false,
      );
    expect((await classify(a)).allowed).toBe(true);
    expect((await classify(b)).reasons).toEqual(['NO_GRANT']);
  });

  it('denies unknown and inactive accounts', async () => {
    await assign('AUDITOR', { user: '557058:gone' });
    const prc = ids.next('prc');
    const read = (accountId: string) =>
      check(
        'procedure.read',
        { kind: 'PROCEDURE', id: prc },
        procedureFacts(prc),
        ctxOf({ type: 'USER', accountId }),
      );
    expect((await read('557058:gone')).reasons).toEqual(['PRINCIPAL_INACTIVE']);
    await addUser('557058:gone', { status: 'INACTIVE' });
    expect((await read('557058:gone')).reasons).toEqual(['PRINCIPAL_INACTIVE']);
    await addUser('557058:gone', { accountType: 'customer' });
    expect((await read('557058:gone')).reasons).toEqual(['PRINCIPAL_INACTIVE']);
  });

  it('denies agents controlled work and apps anything controlled (S03-AC-020/021)', async () => {
    await assign('PUBLISHER_CONTROL_OWNER', { user: U });
    const prc = ids.next('prc');
    const version: ResourceRef = { kind: 'PROCEDURE_VERSION', id: 'prv_1' };
    const agent: Principal = {
      type: 'AGENT_ON_BEHALF_OF_USER',
      accountId: U,
      agent: 'ROVO',
      toolKey: 'procedure.publish',
    };
    const byAgent = await checkIn(
      'procedure.publish',
      version,
      versionFacts(prc),
      false,
      ctxOf(agent),
    );
    expect([byAgent.allowed, byAgent.reasons]).toEqual([false, ['AGENT_CONTROLLED_ACTION']]);
    const app: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };
    const byApp = await checkIn('procedure.publish', version, versionFacts(prc), false, ctxOf(app));
    expect(byApp.reasons).toEqual(['PRINCIPAL_TYPE_NOT_PERMITTED']);
    const byUser = await checkIn('procedure.publish', version, versionFacts(prc), false);
    expect(byUser.allowed).toBe(true);
  });
});

describe('policy consistency (S03-DR-048)', () => {
  it('holds back a revocation until the controlled command commits', async () => {
    const member = await assign('PUBLISHER_CONTROL_OWNER', { user: U });
    const prc = ids.next('prc');
    const version: ResourceRef = { kind: 'PROCEDURE_VERSION', id: 'prv_1' };

    const { held, release } = gate();
    const command = inTenant(async (tx) => {
      const decision = await service.authorize(
        ctxOf(),
        'procedure.publish',
        version,
        versionFacts(prc),
        {
          tx,
          controlled: false,
        },
      );
      await held;
      return decision.allowed;
    });
    await sleep(200);
    let revoked = false;
    const revocation = revoke(member).then(() => {
      revoked = true;
    });
    await sleep(300);
    expect(revoked).toBe(false);
    release();
    expect(await command).toBe(true);
    await revocation;
    expect(revoked).toBe(true);
    const after = await checkIn('procedure.publish', version, versionFacts(prc), false);
    expect([after.allowed, after.reasons]).toEqual([false, ['NO_GRANT']]);
  });

  it('fails closed when IAM rows changed without a version bump', async () => {
    await assign('AUDITOR', { user: U }, false);
    const prc = ids.next('prc');
    await expect(
      check('procedure.read', { kind: 'PROCEDURE', id: prc }, procedureFacts(prc)),
    ).rejects.toMatchObject({ invariant: 'iam.policy_drift' });
    expect(events.at(-1)).toMatchObject({ decision: 'ERROR', permission: 'procedure.read' });
  });

  it('refuses a controlled check outside a command transaction', async () => {
    const prc = ids.next('prc');
    await expect(
      check('procedure.publish', { kind: 'PROCEDURE_VERSION', id: 'prv_1' }, versionFacts(prc)),
    ).rejects.toMatchObject({ invariant: 'iam.controlled_without_tx' });
  });
});

describe('group grants', () => {
  const G = '557058:g';

  it('uses cached groups within their freshness class', async () => {
    await assign('PUBLISHER_CONTROL_OWNER', { group: 'grp-pc' });
    await addUser(G, { groups: ['grp-pc'], syncedAgoMs: 30_000 });
    const prc = ids.next('prc');
    const version: ResourceRef = { kind: 'PROCEDURE_VERSION', id: 'prv_1' };
    const ctx = ctxOf({ type: 'USER', accountId: G });

    const publish = await checkIn('procedure.publish', version, versionFacts(prc), false, ctx);
    expect([publish.allowed, publish.reasons]).toEqual([true, ['GRANT_VIA_GROUP']]);
    expect(publish.trace?.groupFreshnessSeconds).toBe(30);

    await addUser(G, { groups: ['grp-pc'], syncedAgoMs: 120_000 });
    await expect(
      checkIn('procedure.publish', version, versionFacts(prc), false, ctx),
    ).rejects.toBeInstanceOf(GroupsUnavailableError);
    const read = await check(
      'procedure.read',
      { kind: 'PROCEDURE', id: prc },
      procedureFacts(prc),
      ctx,
    );
    expect([read.allowed, read.reasons]).toEqual([true, ['GRANT_VIA_GROUP']]);
  });

  it('reports each decision for the metrics', async () => {
    await assign('AUDITOR', { user: U });
    const prc = ids.next('prc');
    await check('procedure.read', { kind: 'PROCEDURE', id: prc }, procedureFacts(prc));
    await check('procedure.author', { kind: 'PROCEDURE', id: prc }, procedureFacts(prc));
    expect(
      events.map((e) => [e.permission, e.decision, e.code, e.principalType, e.controlled]),
    ).toEqual([
      ['procedure.read', 'ALLOW', null, 'USER', false],
      ['procedure.author', 'DENY', 'FORBIDDEN', 'USER', false],
    ]);
  });
});
