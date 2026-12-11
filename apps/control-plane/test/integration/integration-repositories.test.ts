import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdapterHealthRepository } from '../../src/modules/integration/infra/adapter-health-repository.js';
import { IntegrationConnectionRepository } from '../../src/modules/integration/infra/connection-repository.js';
import type { NewIntegrationConnection } from '../../src/modules/integration/infra/connection-repository.js';
import { ExecutionIssueLinkRepository } from '../../src/modules/integration/infra/issue-link-repository.js';
import type { NewExecutionIssueLink } from '../../src/modules/integration/infra/issue-link-repository.js';
import {
  DISPATCH_LEASE_MS,
  IntegrationJobRepository,
} from '../../src/modules/integration/infra/job-repository.js';
import type { NewIntegrationJob } from '../../src/modules/integration/infra/job-repository.js';

/**
 * T15-012: the integration repositories on the S02 tenant-scoped base. Intents are recorded once
 * per key (S15-DR-052, INT-006), dispatchers claim due jobs with `FOR UPDATE SKIP LOCKED` (S15
 * design §6.3), and a duplicate link insert race replays the committed link (S15 design §7.3).
 */
/** A test instant; the literals here are well-formed. */
const at = (iso: string) => iso as Instant;
const START = at('2026-12-11T09:00:00.000Z');
const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;

const ids = new UlidGenerator();
const clock = new FixedClock(START);
const connections = new IntegrationConnectionRepository(clock);
const jobs = new IntegrationJobRepository(clock);
const links = new ExecutionIssueLinkRepository(clock);
const health = new AdapterHealthRepository(clock);

let tdb: TestDatabase;
let tenant: TenantId;
let connectionId: PrefixedId<'ixn'>;
let keys = 0;

const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

async function provisionTenant(cloudId: string): Promise<TenantId> {
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

const jiraConnection = (overrides: Partial<NewIntegrationConnection> = {}) => ({
  id: ids.next('ixn'),
  provider: 'JIRA' as const,
  adapterKey: 'adapter:jira-work-items',
  adapterVersion: '1.0.0',
  config: { workItemRules: [], backlink: { enabled: true, titleKey: 'pos.jira.backlink' } },
  configHash: HASH_A,
  capabilities: { requireReadback: true, operations: ['jira.issue.create'] },
  createdBy: 'app:LIFECYCLE',
  ...overrides,
});

function intent(overrides: Partial<NewIntegrationJob> = {}): NewIntegrationJob {
  keys += 1;
  return {
    id: ids.next('ijb'),
    connectionId,
    adapterKey: 'adapter:jira-work-items',
    adapterVersion: '1.0.0',
    operation: 'jira.issue.create',
    idempotencyKey: `ik1:${keys.toString(16).padStart(64, '0')}`,
    requestHash: HASH_A,
    intent: { ruleKey: 'containment', target: { projectId: '10000', issueTypeId: '10001' } },
    principalMode: 'APP',
    originModule: 'runtime',
    originAggregateType: 'execution_run',
    originAggregateId: ids.next('run'),
    originRevision: 3,
    decisionRef: {
      decisionId: ids.next('dec'),
      decisionRevision: 1,
      obligationRevision: 2,
      obligationKey: 'containment',
    },
    correlationId: ids.next('cor'),
    ...overrides,
  };
}

const issueLink = (overrides: Partial<NewExecutionIssueLink> = {}): NewExecutionIssueLink => ({
  id: ids.next('ilk'),
  runId: ids.next('run'),
  linkRole: 'WORK_ITEM',
  jiraIssueId: '10042',
  jiraIssueKeyCached: 'QA-42',
  createdBy: 'job:integration.dispatch',
  ...overrides,
});

/** Resolves once some backend of this database waits on a lock (or fails after ~5 s). */
async function someoneWaitsOnALock(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [row] = await tdb.postgres.sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((row?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no backend waited on a lock');
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = () => {
      done();
    };
  });
  return { promise, resolve };
}

/**
 * Runs `first` in a transaction that stays open until `second`, in its own transaction, waits on
 * it; then lets the first commit. Returns both results.
 */
async function race<T>(
  first: (tx: Tx) => Promise<T>,
  second: (tx: Tx) => Promise<T>,
): Promise<[T, T]> {
  const firstDone = deferred();
  const release = deferred();
  const a = inTenant(async (tx) => {
    const out = await first(tx);
    firstDone.resolve();
    await release.promise;
    return out;
  });
  await firstDone.promise;
  const b = inTenant(second);
  await someoneWaitsOnALock();
  release.resolve();
  return Promise.all([a, b]);
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  clock.set(START);
  tenant = await provisionTenant('cloud-a');
  const { connection } = await inTenant((tx) =>
    connections.insertIfAbsent(tx, tenant, jiraConnection()),
  );
  connectionId = connection.id;
});

describe('IntegrationConnectionRepository', () => {
  it('creates one connection per adapter key and returns it on later installs', async () => {
    const first = await inTenant((tx) => connections.findById(tx, connectionId));
    expect(first).toMatchObject({
      tenantId: tenant,
      provider: 'JIRA',
      mode: 'LIVE',
      status: 'ACTIVE',
      config: { workItemRules: [], backlink: { enabled: true } },
      dataOrigin: 'LIVE',
      createdBy: 'app:LIFECYCLE',
      updatedBy: 'app:LIFECYCLE',
      createdAt: START,
      revision: 1,
    });

    const again = await inTenant((tx) => connections.insertIfAbsent(tx, tenant, jiraConnection()));
    expect(again).toEqual({ connection: first, created: false });

    const confluence = await inTenant((tx) =>
      connections.insertIfAbsent(
        tx,
        tenant,
        jiraConnection({ provider: 'CONFLUENCE', adapterKey: 'adapter:confluence-source' }),
      ),
    );
    expect(confluence.created).toBe(true);
  });

  it('updates a locked connection under optimistic concurrency', async () => {
    clock.advance(60_000);
    const updated = await inTenant(async (tx) => {
      await connections.lock(tx, connectionId);
      return connections.update(tx, connectionId, 1, {
        status: 'DISABLED',
        config: { workItemRules: [{ ruleKey: 'containment', enabled: false }] },
        updatedBy: 'user:557058:admin',
      });
    });
    expect(updated).toMatchObject({
      status: 'DISABLED',
      config: { workItemRules: [{ ruleKey: 'containment', enabled: false }] },
      updatedBy: 'user:557058:admin',
      updatedAt: '2026-12-11T09:01:00.000Z',
      revision: 2,
    });

    await expect(
      inTenant(async (tx) => {
        await connections.lock(tx, connectionId);
        return connections.update(tx, connectionId, 1, { updatedBy: 'user:557058:admin' });
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT_STALE_REVISION' });
    await expect(
      inTenant((tx) => connections.update(tx, connectionId, 2, { updatedBy: 'app:LIFECYCLE' })),
    ).rejects.toMatchObject({ invariant: 'repo.update_unlocked' });
  });
});

describe('IntegrationJobRepository.recordIntent (S15-DR-052)', () => {
  it('records the intent once and replays it for the same request', async () => {
    const input = intent();
    const first = await inTenant((tx) => jobs.recordIntent(tx, tenant, input));
    expect(first.replayed).toBe(false);
    expect(first.job).toMatchObject({
      id: input.id,
      connectionId,
      status: 'INTENT_RECORDED',
      intent: input.intent,
      decisionRef: input.decisionRef,
      originRevision: 3,
      attemptCount: 0,
      maxAttempts: 8,
      nextAttemptAt: START,
      dispatchLeaseUntil: null,
      revision: 1,
    });

    const replay = await inTenant((tx) =>
      jobs.recordIntent(tx, tenant, { ...input, id: ids.next('ijb') }),
    );
    expect(replay).toEqual({ job: first.job, replayed: true });
  });

  it('refuses the same key with a different request', async () => {
    const input = intent();
    await inTenant((tx) => jobs.recordIntent(tx, tenant, input));
    await expect(
      inTenant((tx) =>
        jobs.recordIntent(tx, tenant, { ...input, id: ids.next('ijb'), requestHash: HASH_B }),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(await tdb.postgres.sql('SELECT id FROM public.integration_jobs ORDER BY id')).toEqual([
      { id: input.id },
    ]);
  });

  it('keeps one job when the same intent is recorded concurrently', async () => {
    const input = intent();
    const [first, second] = await race(
      (tx) => jobs.recordIntent(tx, tenant, input),
      (tx) => jobs.recordIntent(tx, tenant, { ...input, id: ids.next('ijb') }),
    );
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ job: first.job, replayed: true });
  });
});

describe('IntegrationJobRepository.claimNextDue (S15 design §6.3)', () => {
  it('claims due jobs oldest first, counts the attempt and leases them', async () => {
    const early = intent({ nextAttemptAt: at('2026-12-11T08:59:00.000Z') });
    const due = intent();
    const later = intent({ nextAttemptAt: at('2026-12-11T09:05:00.000Z') });
    await inTenant(async (tx) => {
      for (const input of [later, due, early]) await jobs.recordIntent(tx, tenant, input);
    });

    const claimed = await inTenant((tx) => jobs.claimNextDue(tx, tenant));
    expect(claimed).toMatchObject({
      id: early.id,
      status: 'DISPATCHED',
      attemptCount: 1,
      lastAttemptAt: START,
      dispatchLeaseUntil: new Date(Date.parse(START) + DISPATCH_LEASE_MS).toISOString(),
      revision: 2,
    });
    expect((await inTenant((tx) => jobs.claimNextDue(tx, tenant)))?.id).toBe(due.id);
    expect(await inTenant((tx) => jobs.claimNextDue(tx, tenant))).toBeNull();

    clock.set('2026-12-11T09:05:00.000Z');
    expect((await inTenant((tx) => jobs.claimNextDue(tx, tenant)))?.id).toBe(later.id);
  });

  it('claims a retryable job again until its attempts are spent', async () => {
    const input = intent({ maxAttempts: 2 });
    await inTenant((tx) => jobs.recordIntent(tx, tenant, input));
    const retry = (expected: number) =>
      inTenant(async (tx) => {
        await jobs.lock(tx, input.id);
        return jobs.update(tx, input.id, expected, {
          status: 'FAILED_RETRYABLE',
          nextAttemptAt: START,
          dispatchLeaseUntil: null,
          lastErrorCode: 'DEPENDENCY_UNAVAILABLE',
          lastErrorDetail: { httpStatus: 503, detailKey: 'pos.integration.upstreamUnavailable' },
        });
      });

    expect((await inTenant((tx) => jobs.claimNextDue(tx, tenant)))?.attemptCount).toBe(1);
    await retry(2);
    expect((await inTenant((tx) => jobs.claimNextDue(tx, tenant)))?.attemptCount).toBe(2);
    const exhausted = await retry(4);
    expect(exhausted).toMatchObject({
      status: 'FAILED_RETRYABLE',
      attemptCount: 2,
      lastErrorDetail: { httpStatus: 503 },
    });
    expect(await inTenant((tx) => jobs.claimNextDue(tx, tenant))).toBeNull();
  });

  it('lets a concurrent dispatcher skip a claimed job instead of waiting (SKIP LOCKED)', async () => {
    const one = intent({ nextAttemptAt: at('2026-12-11T08:58:00.000Z') });
    const two = intent({ nextAttemptAt: at('2026-12-11T08:59:00.000Z') });
    await inTenant(async (tx) => {
      await jobs.recordIntent(tx, tenant, one);
      await jobs.recordIntent(tx, tenant, two);
    });

    const firstClaimed = deferred();
    const release = deferred();
    const first = inTenant(async (tx) => {
      const job = await jobs.claimNextDue(tx, tenant);
      firstClaimed.resolve();
      await release.promise;
      return job;
    });
    await firstClaimed.promise;
    // The first transaction still holds its row lock: these must return without waiting.
    const second = await inTenant((tx) => jobs.claimNextDue(tx, tenant));
    const third = await inTenant((tx) => jobs.claimNextDue(tx, tenant));
    release.resolve();

    expect((await first)?.id).toBe(one.id);
    expect(second?.id).toBe(two.id);
    expect(third).toBeNull();
    expect(
      await tdb.postgres.sql(
        'SELECT id, status, attempt_count FROM public.integration_jobs ORDER BY id',
      ),
    ).toEqual([
      { id: one.id, status: 'DISPATCHED', attempt_count: 1 },
      { id: two.id, status: 'DISPATCHED', attempt_count: 1 },
    ]);
  });
});

describe('IntegrationJobRepository transitions', () => {
  it('stores the receipt of a locked job and refuses stale revisions', async () => {
    const input = intent();
    await inTenant((tx) => jobs.recordIntent(tx, tenant, input));
    await inTenant((tx) => jobs.claimNextDue(tx, tenant));

    const succeeded = await inTenant(async (tx) => {
      await jobs.lock(tx, input.id);
      return jobs.update(tx, input.id, 2, {
        status: 'SUCCEEDED',
        dispatchLeaseUntil: null,
        nextAttemptAt: null,
        externalOperationId: '10042',
        receipt: { outcome: 'SUCCEEDED', externalId: '10042', key: 'QA-42' },
      });
    });
    expect(succeeded).toMatchObject({
      status: 'SUCCEEDED',
      externalOperationId: '10042',
      receipt: { outcome: 'SUCCEEDED', key: 'QA-42' },
      dispatchLeaseUntil: null,
      revision: 3,
    });

    await expect(
      inTenant(async (tx) => {
        await jobs.lock(tx, input.id);
        return jobs.update(tx, input.id, 2, { status: 'FAILED_PERMANENT' });
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT_STALE_REVISION' });
  });

  it('lists the jobs of an origin aggregate', async () => {
    const runId = ids.next('run');
    const create = intent({ originAggregateId: runId });
    const backlink = intent({ originAggregateId: runId, operation: 'jira.remotelink.upsert' });
    await inTenant(async (tx) => {
      await jobs.recordIntent(tx, tenant, create);
      await jobs.recordIntent(tx, tenant, backlink);
      await jobs.recordIntent(tx, tenant, intent());
    });
    const listed = await inTenant((tx) => jobs.listByOrigin(tx, tenant, 'execution_run', runId));
    expect(listed.map((job) => job.id)).toEqual([create.id, backlink.id]);
  });
});

describe('ExecutionIssueLinkRepository', () => {
  it('links a run to an issue once per role and replays duplicates', async () => {
    const input = issueLink();
    const first = await inTenant((tx) => links.linkIssue(tx, tenant, input));
    expect(first.replayed).toBe(false);
    expect(first.link).toMatchObject({
      id: input.id,
      runId: input.runId,
      linkRole: 'WORK_ITEM',
      jiraIssueId: '10042',
      linkState: 'ACTIVE',
      consecutiveAccessFailures: 0,
      createdAt: START,
      revision: 1,
    });

    const duplicate = await inTenant((tx) =>
      links.linkIssue(tx, tenant, { ...input, id: ids.next('ilk') }),
    );
    expect(duplicate).toEqual({ link: first.link, replayed: true });

    const related = await inTenant((tx) =>
      links.linkIssue(tx, tenant, { ...input, id: ids.next('ilk'), linkRole: 'RELATED' }),
    );
    expect(related.replayed).toBe(false);
  });

  it('replays the committed link when a duplicate insert races it', async () => {
    const input = issueLink();
    const [first, second] = await race(
      (tx) => links.linkIssue(tx, tenant, input),
      (tx) => links.linkIssue(tx, tenant, { ...input, id: ids.next('ilk') }),
    );
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ link: first.link, replayed: true });
    expect(await tdb.postgres.sql('SELECT id FROM public.execution_issue_links')).toEqual([
      { id: input.id },
    ]);
  });

  it('links again after an unlink and lists live links only', async () => {
    const input = issueLink();
    await inTenant((tx) => links.linkIssue(tx, tenant, input));
    const unlinked = await inTenant(async (tx) => {
      await links.lock(tx, input.id);
      return links.update(tx, input.id, 1, {
        linkState: 'UNLINKED',
        unlinkedAt: START,
        unlinkedBy: 'user:557058:admin',
      });
    });
    expect(unlinked).toMatchObject({ linkState: 'UNLINKED', unlinkedAt: START, revision: 2 });

    const relinked = await inTenant((tx) =>
      links.linkIssue(tx, tenant, { ...input, id: ids.next('ilk') }),
    );
    expect(relinked.replayed).toBe(false);
    const byIssue = await inTenant((tx) => links.liveLinksByIssue(tx, tenant, '10042'));
    const byRun = await inTenant((tx) => links.liveLinksByRun(tx, tenant, input.runId));
    expect(byIssue.map((l) => l.id)).toEqual([relinked.link.id]);
    expect(byRun.map((l) => l.id)).toEqual([relinked.link.id]);
  });

  it('records the job that created a link and its backlink job', async () => {
    const create = intent();
    const backlink = intent({ operation: 'jira.remotelink.upsert' });
    await inTenant(async (tx) => {
      await jobs.recordIntent(tx, tenant, create);
      await jobs.recordIntent(tx, tenant, backlink);
    });
    const input = issueLink({ createdByJobId: create.id });
    await inTenant((tx) => links.linkIssue(tx, tenant, input));
    const updated = await inTenant(async (tx) => {
      await links.lock(tx, input.id);
      return links.update(tx, input.id, 1, {
        backlinkJobId: backlink.id,
        remoteLinkGlobalId: `procedureos:${tenant}:${input.runId}`,
        lastKnownStatusName: 'In Progress',
        lastKnownStatusCategory: 'IN_PROGRESS',
        sourceUpdatedAt: at('2026-12-11T08:30:00.000Z'),
        lastSyncedAt: START,
      });
    });
    expect(updated).toMatchObject({
      createdByJobId: create.id,
      backlinkJobId: backlink.id,
      lastKnownStatusCategory: 'IN_PROGRESS',
      sourceUpdatedAt: '2026-12-11T08:30:00.000Z',
    });
  });
});

describe('AdapterHealthRepository', () => {
  it('records a check and replaces its state on the next report', async () => {
    const report = {
      connectionId,
      checkKey: 'reachability',
      adapterKey: 'adapter:jira-work-items',
      status: 'HEALTHY' as const,
      lastCheckedAt: START,
      lastSuccessAt: START,
      lastFailureAt: null,
      consecutiveFailures: 0,
      checkedBy: 'SCHEDULED' as const,
    };
    const first = await inTenant((tx) => health.record(tx, tenant, report));
    expect(first).toMatchObject({
      status: 'HEALTHY',
      permissionGaps: [],
      knownLimitations: [],
      detail: {},
      errorRate1h: null,
      createdAt: START,
      revision: 1,
    });

    const later = clock.advance(15 * 60_000);
    const gap = {
      kind: 'PROJECT_NOT_BROWSABLE_BY_APP',
      target: { projectId: '10000' },
      detectedAt: later,
      remediationKey: 'pos.admin.gap.projectNotBrowsable',
    };
    const second = await inTenant((tx) =>
      health.record(tx, tenant, {
        ...report,
        status: 'DEGRADED',
        lastCheckedAt: later,
        lastFailureAt: later,
        consecutiveFailures: 1,
        errorRate1h: 0.125,
        latencyP95Ms1h: 840,
        permissionGaps: [gap],
        detail: { lastErrorCode: 'FORBIDDEN' },
      }),
    );
    expect(second).toMatchObject({
      status: 'DEGRADED',
      lastSuccessAt: START,
      lastFailureAt: later,
      consecutiveFailures: 1,
      errorRate1h: 0.125,
      latencyP95Ms1h: 840,
      permissionGaps: [gap],
      detail: { lastErrorCode: 'FORBIDDEN' },
      createdAt: START,
      updatedAt: later,
      revision: 2,
    });

    await inTenant((tx) => health.record(tx, tenant, { ...report, checkKey: 'app_read_access' }));
    const listed = await inTenant((tx) => health.listByConnection(tx, tenant, connectionId));
    expect(listed.map((check) => check.checkKey)).toEqual(['app_read_access', 'reachability']);
  });
});
