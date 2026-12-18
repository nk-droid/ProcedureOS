import { setTimeout as sleep } from 'node:timers/promises';
import { IAM_EVENTS, TENANCY_EVENTS, buildEventRegistry } from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  Clock,
  ResourceRef,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelOutboxWriter, SystemClock, UlidGenerator, moduleDb } from '@procedureos/kernel';
import type { Database, Isolation, NotificationListener } from '@procedureos/kernel';
import {
  FIT_TEST,
  FixedClock,
  createTestDatabase,
  trustedContext,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { policyListenerTelemetry } from '../../src/composition/iam.js';
import { IamAuthorizationService } from '../../src/modules/iam/app/authorization-service.js';
import { IdentityDirectory } from '../../src/modules/iam/app/identity-directory.js';
import { PolicyStore } from '../../src/modules/iam/app/policy-store.js';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import type { PolicyVersionRef } from '../../src/modules/iam/app/policy-versioning.js';
import { PolicyChangeListener } from '../../src/modules/iam/infra/policy-cache.js';
import type { PolicyListenerEvent } from '../../src/modules/iam/infra/policy-cache.js';
import { TenancyTenantResolver } from '../../src/modules/tenancy/index.js';

/**
 * T03-023: revocation linearization and the policy cache (S03-DR-048). Controlled checks read the
 * policy under `FOR SHARE` in the command transaction, so they serialize against a revocation
 * running on another connection (S03-AC-046); non-controlled checks use the cache, which the
 * `pos_policy_changed` listener evicts and which is never older than 5 s without it.
 */
const ids = new UlidGenerator();
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});
const ADMIN = 'user:557058:admin';
const U = '557058:u';
/** Before any wall-clock reading, for the checks on a `SystemClock`. */
const VALID_FROM = '2020-01-01T00:00:00.000Z';
const TTL_MS = 5_000;
/** The columns this test reads and writes in the command and revocation transactions. */
type Tables = {
  tenants: { id: string; current_policy_version_no: string };
  role_members: {
    id: string;
    status: string;
    revoked_at: string | null;
    revoked_by: string | null;
  };
};

let tdb: TestDatabase;
let clock: FixedClock;
let tenantId: TenantId;
let listeners: PolicyChangeListener[];

const ctxOf = (): TrustedContext =>
  trustedContext({
    tenantId,
    principal: { type: 'USER', accountId: U },
    correlationId: ids.next('cor'),
  });

const inTenant = <T>(fn: (tx: Tx) => Promise<T>, isolation?: Isolation) =>
  tdb.db.withTenantTx(ctxOf(), isolation === undefined ? {} : { isolation, retries: 1 }, fn);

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
  const tenant = await resolver.resolve(
    {
      cloudId: 'cloud-a',
      environmentId: FIT_TEST.environmentId,
      installationId: FIT_TEST.installationId,
    },
    {
      context: {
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
      },
      appId: FIT_TEST.appId,
      moduleType: 'jira:globalPage',
    },
  );
  if (tenant === null) throw new Error('no tenant provisioned');
  return tenant;
}

const bump = (tx: Tx): Promise<PolicyVersionRef> =>
  bumpPolicyVersion(
    tx,
    { ids, outbox },
    {
      tenantId,
      cause: 'MEMBER_CHANGED',
      command: 'revokeRoleAssignment',
      correlationId: ids.next('cor'),
      createdBy: ADMIN,
      now: clock.now(),
    },
  );

async function assign(role: string): Promise<string> {
  const id = ids.next('rmb');
  await tdb.postgres.sql(
    `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
       valid_from, granted_by, granted_at)
     SELECT $1, $2, r.id, 'USER', $3, $4, $5, now()
       FROM public.roles r WHERE r.tenant_id = $2 AND r.key = $6`,
    [id, tenantId, U, VALID_FROM, ADMIN, role],
  );
  await inTenant(bump);
  return id;
}

/**
 * Revokes a membership and bumps the version in one transaction on its own connection, as the
 * revocation command does; `beforeCommit` runs while it holds the tenant row.
 */
function revoke(
  memberId: string,
  beforeCommit: () => Promise<void> = () => Promise.resolve(),
): Promise<PolicyVersionRef> {
  return inTenant(async (tx) => {
    await moduleDb<Tables>(tx)
      .updateTable('role_members')
      .set({ status: 'REVOKED', revoked_at: clock.now(), revoked_by: ADMIN })
      .where('id', '=', memberId)
      .executeTakeFirstOrThrow();
    const ref = await bump(tx);
    await beforeCommit();
    return ref;
  });
}

/** The version the transaction sees now, unlocked: its first statement starts it. */
async function versionSeen(tx: Tx): Promise<number> {
  const row = await moduleDb<Tables>(tx)
    .selectFrom('tenants')
    .select('current_policy_version_no')
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  return Number(row.current_policy_version_no);
}

function serviceWith(policies: PolicyStore, serviceClock: Clock): IamAuthorizationService {
  return new IamAuthorizationService({
    db: tdb.db,
    clock: serviceClock,
    policies,
    directory: new IdentityDirectory({ clock: serviceClock }),
    sod: () => [],
  });
}

const prc = ids.next('prc');
const version: ResourceRef = { kind: 'PROCEDURE_VERSION', id: 'prv_1' };
const procedure: ResourceRef = { kind: 'PROCEDURE', id: prc };
const loaded = () => ({ loadedAt: clock.now(), loadedBy: 'test' });
const versionFacts = (): AuthzFacts => ({
  kind: 'PROCEDURE_VERSION',
  procedureId: prc,
  versionId: 'prv_1',
  ownerAccountIds: [],
  draftAuthorAccountIds: [],
  reviews: [],
  policies: {},
  ...loaded(),
});
const procedureFacts = (): AuthzFacts => ({
  kind: 'PROCEDURE',
  procedureId: prc,
  ownerAccountIds: [],
  ...loaded(),
});

/** `procedure.publish` (controlled) inside the command transaction, as the kernel's S9 does. */
const publish = (service: IamAuthorizationService, tx: Tx): Promise<AuthzDecision> =>
  service.authorize(ctxOf(), 'procedure.publish', version, versionFacts(), {
    tx,
    controlled: true,
  });

/** `procedure.author` (not controlled) in its own read transaction: the cached policy. */
const author = (service: IamAuthorizationService): Promise<AuthzDecision> =>
  service.authorize(ctxOf(), 'procedure.author', procedure, procedureFacts());

/** A promise the test resolves when it chooses. */
function gate(): { held: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/**
 * Polls `check` every `everyMs` until it denies, timing it in real milliseconds after `since`.
 * `staleMs`: the latest start of a check that was still allowed (the staleness observed, `null`
 * when none was); `deniedMs`: when the first denial returned.
 */
async function untilDenied(
  since: number,
  check: () => Promise<AuthzDecision>,
  everyMs: number,
): Promise<{ readonly staleMs: number | null; readonly deniedMs: number }> {
  let staleMs: number | null = null;
  for (;;) {
    const startedMs = Date.now() - since;
    if (!(await check()).allowed) return { staleMs, deniedMs: Date.now() - since };
    staleMs = startedMs;
    if (startedMs > 2 * TTL_MS) throw new Error('the revocation was never seen');
    await sleep(everyMs);
  }
}

function listenerOf(
  policies: PolicyStore,
  onEvent: (event: PolicyListenerEvent) => void = () => undefined,
  db: Pick<Database, 'listen'> = tdb.db,
): PolicyChangeListener {
  const listener = new PolicyChangeListener({ db, policies, onEvent, retryDelayMs: () => 10 });
  listeners.push(listener);
  return listener;
}

/** Ends the policy listener's backend as an operator or a failover would. */
async function terminateListener(): Promise<number> {
  const rows = await tdb.postgres.sql<{ pid: number }>(
    `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND query = 'LISTEN pos_policy_changed'`,
    [tdb.postgres.database],
  );
  for (const { pid } of rows) await tdb.postgres.sql('SELECT pg_terminate_backend($1)', [pid]);
  return rows.length;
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
  listeners = [];
  tenantId = await provision();
  await tdb.postgres.sql(
    `INSERT INTO public.tenant_users (tenant_id, account_id, account_type, status)
     VALUES ($1, $2, 'atlassian', 'ACTIVE')`,
    [tenantId, U],
  );
});

afterEach(async () => {
  await Promise.all(listeners.map((listener) => listener.close()));
});

describe('controlled commands racing a revocation (S03-AC-046)', () => {
  it.each(['READ_COMMITTED', 'SERIALIZABLE'] as const)(
    'denies a command that began before the revocation committed and commits after (%s)',
    async (isolation) => {
      const member = await assign('PUBLISHER_CONTROL_OWNER');
      const service = serviceWith(new PolicyStore({ clock }), clock);
      const began = gate();
      const committed = gate();
      const order: string[] = [];
      const seen: number[] = [];

      const command = inTenant(async (tx) => {
        seen.push(await versionSeen(tx));
        began.release();
        await committed.held;
        const decision = await publish(service, tx);
        order.push('command decided');
        return decision;
      }, isolation);
      await began.held;
      const revoked = await revoke(member);
      order.push('revocation committed');
      committed.release();
      const decision = await command;
      order.push('command committed');

      expect([decision.allowed, decision.reasons]).toEqual([false, ['NO_GRANT']]);
      expect(decision.policyVersionId).toBe(revoked.policyVersionId);
      expect(order).toEqual(['revocation committed', 'command decided', 'command committed']);
      // A serializable command fails its first attempt (40001) and its retry is denied.
      expect(seen).toEqual(
        isolation === 'SERIALIZABLE'
          ? [revoked.versionNo - 1, revoked.versionNo]
          : [revoked.versionNo - 1],
      );
    },
  );

  it('waits out a revocation in flight, then denies', async () => {
    const member = await assign('PUBLISHER_CONTROL_OWNER');
    const service = serviceWith(new PolicyStore({ clock }), clock);
    const bumped = gate();
    const commit = gate();
    const order: string[] = [];

    const command = inTenant(async (tx) => {
      await versionSeen(tx);
      await bumped.held;
      const decision = await publish(service, tx);
      order.push('command decided');
      return decision;
    });
    const revocation = revoke(member, async () => {
      bumped.release();
      await commit.held;
    }).then((ref) => {
      order.push('revocation committed');
      return ref;
    });
    await bumped.held;
    // The command's FOR SHARE waits on the revocation's lock of the tenant row.
    await sleep(300);
    expect(order).toEqual([]);
    commit.release();
    const [decision, revoked] = await Promise.all([command, revocation]);

    expect(order).toEqual(['revocation committed', 'command decided']);
    expect([decision.allowed, decision.policyVersionId]).toEqual([false, revoked.policyVersionId]);
  });

  it('holds the revocation back until an allowed command commits', async () => {
    const member = await assign('PUBLISHER_CONTROL_OWNER');
    const service = serviceWith(new PolicyStore({ clock }), clock);
    const decided = gate();
    const finish = gate();
    const order: string[] = [];

    const command = inTenant(async (tx) => {
      const decision = await publish(service, tx);
      decided.release();
      await finish.held;
      return decision;
    }).then((decision) => {
      order.push('command committed');
      return decision;
    });
    await decided.held;
    const revocation = revoke(member).then((ref) => {
      order.push('revocation committed');
      return ref;
    });
    // The revocation's version bump waits on the command's FOR SHARE.
    await sleep(300);
    expect(order).toEqual([]);
    finish.release();
    const [decision, revoked] = await Promise.all([command, revocation]);

    // The allowed action committed before the revocation, on the version the revocation replaced.
    expect(order).toEqual(['command committed', 'revocation committed']);
    expect(decision.allowed).toBe(true);
    const [row] = await tdb.postgres.sql<{ version_no: string }>(
      'SELECT version_no FROM public.authorization_policy_versions WHERE id = $1',
      [decision.policyVersionId],
    );
    expect(Number(row?.version_no)).toBe(revoked.versionNo - 1);
    await expect(inTenant((tx) => publish(service, tx))).resolves.toMatchObject({
      allowed: false,
      policyVersionId: revoked.policyVersionId,
    });
  });
});

describe('non-controlled staleness (S03-DR-048)', () => {
  it('stays within the 5 s TTL while no listener runs', async () => {
    const member = await assign('PROCEDURE_AUTHOR');
    const service = serviceWith(new PolicyStore({ clock: new SystemClock() }), new SystemClock());
    const loadedAt = Date.now();
    expect((await author(service)).allowed).toBe(true);
    await revoke(member);
    const committedAt = Date.now();

    const { staleMs } = await untilDenied(committedAt, () => author(service), 25);
    // Served from the cache until the entry, loaded before the revocation, expired: the grant
    // outlived the revocation, but by less than 5 s.
    expect(Date.now() - loadedAt).toBeGreaterThanOrEqual(TTL_MS);
    expect(staleMs).not.toBeNull();
    expect(staleMs).toBeLessThan(TTL_MS);
  });

  it('sees a revocation almost at once while the listener runs', async () => {
    const member = await assign('PROCEDURE_AUTHOR');
    // The clock never moves: only the notification can end the entry.
    const policies = new PolicyStore({ clock });
    const service = serviceWith(policies, clock);
    const listener = listenerOf(policies);
    await listener.start();
    expect(listener.listening).toBe(true);
    expect((await author(service)).allowed).toBe(true);
    await revoke(member);

    const { deniedMs } = await untilDenied(Date.now(), () => author(service), 5);
    expect(deniedMs).toBeLessThan(1_000);
  });

  it('flushes every policy when it listens again after losing its connection', async () => {
    const member = await assign('PROCEDURE_AUTHOR');
    const policies = new PolicyStore({ clock });
    const service = serviceWith(policies, clock);
    const metrics = new Registry();
    const telemetry = policyListenerTelemetry(metrics, {
      info: () => undefined,
      warn: () => undefined,
    });
    const events: PolicyListenerEvent['type'][] = [];
    // Every reconnect waits until the test lets it through.
    const reconnect = gate();
    let calls = 0;
    const db = {
      listen: async (...args: Parameters<Database['listen']>): Promise<NotificationListener> => {
        calls += 1;
        if (calls > 1) await reconnect.held;
        return tdb.db.listen(...args);
      },
    };
    const listener = listenerOf(
      policies,
      (event) => {
        events.push(event.type);
        telemetry(event);
      },
      db,
    );
    const up = async () =>
      (await metrics.metrics())
        .split('\n')
        .find((line) => line.startsWith('pos_policy_cache_listener_up '));

    await listener.start();
    expect(await up()).toBe('pos_policy_cache_listener_up 1');
    expect((await author(service)).allowed).toBe(true);

    expect(await terminateListener()).toBe(1);
    await expect.poll(() => events.at(-1)).toBe('lost');
    expect(await up()).toBe('pos_policy_cache_listener_up 0');

    // Nobody listens: the notification is lost and the cached grant outlives the revocation.
    await revoke(member);
    await sleep(200);
    expect((await author(service)).allowed).toBe(true);

    expect([calls, listener.listening]).toEqual([2, false]);
    reconnect.release();
    await expect.poll(() => listener.listening).toBe(true);
    expect(await up()).toBe('pos_policy_cache_listener_up 1');
    expect(events).toEqual(['listening', 'lost', 'listening']);
    // The reconnect flushed the cache: the clock has not moved, yet the revocation shows.
    expect((await author(service)).reasons).toEqual(['NO_GRANT']);
  });
});

describe('pos_policy_changed', () => {
  it('is notified on commit with the tenant and version, and never for a rollback', async () => {
    const received: string[] = [];
    const session = await tdb.db.listen('app', ['pos_policy_changed'], {
      onNotification: (_channel, payload) => received.push(payload),
      onLost: () => undefined,
    });
    try {
      const member = await assign('AUDITOR');
      await expect(revoke(member, () => Promise.reject(new Error('rolled back')))).rejects.toThrow(
        'rolled back',
      );
      // Unchanged policy: no new version, no notification.
      expect((await inTenant(bump)).created).toBe(false);
      const revoked = await revoke(member);
      await expect.poll(() => received.length).toBe(2);
      await sleep(100);
      expect(received).toEqual([
        `${tenantId}:${String(revoked.versionNo - 1)}`,
        `${tenantId}:${String(revoked.versionNo)}`,
      ]);
    } finally {
      await session.close();
    }
  });
});
