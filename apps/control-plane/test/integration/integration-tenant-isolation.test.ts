import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { UlidGenerator, mapPgError } from '@procedureos/kernel';
import { FixedClock, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AdapterHealthRepository } from '../../src/modules/integration/infra/adapter-health-repository.js';
import { IntegrationConnectionRepository } from '../../src/modules/integration/infra/connection-repository.js';
import { ExecutionIssueLinkRepository } from '../../src/modules/integration/infra/issue-link-repository.js';
import { IntegrationJobRepository } from '../../src/modules/integration/infra/job-repository.js';

/**
 * S15-AC-030 (INV-01) for T15-012: tenant B never reads, claims, locks or changes tenant A's
 * integration rows, by ID or by any other key. The repositories' own tenant predicate holds with
 * RLS switched off, and RLS stops a caller that names the wrong tenant.
 */
const START = '2026-12-11T09:00:00.000Z' as Instant;
const TABLES = [
  'integration_connections',
  'integration_jobs',
  'execution_issue_links',
  'adapter_health',
] as const;

const ids = new UlidGenerator();
const clock = new FixedClock(START);
const connections = new IntegrationConnectionRepository(clock);
const jobs = new IntegrationJobRepository(clock);
const links = new ExecutionIssueLinkRepository(clock);
const health = new AdapterHealthRepository(clock);

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

const inTenant = <T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, fn);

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

type TenantARows = {
  readonly connectionId: PrefixedId<'ixn'>;
  readonly jobId: PrefixedId<'ijb'>;
  readonly key: { connectionId: string; operation: string; idempotencyKey: string };
  readonly originId: string;
  readonly linkId: PrefixedId<'ilk'>;
  readonly runId: PrefixedId<'run'>;
  readonly issueId: string;
};

/** A connection, a due job, a link and a health check of tenant A. */
async function seedTenantA(): Promise<TenantARows> {
  return inTenant(tenantA, async (tx) => {
    const { connection } = await connections.insertIfAbsent(tx, tenantA, {
      id: ids.next('ixn'),
      provider: 'JIRA',
      adapterKey: 'adapter:jira-work-items',
      adapterVersion: '1.0.0',
      config: { workItemRules: [] },
      configHash: `sha256:${'a'.repeat(64)}`,
      capabilities: { requireReadback: true },
      createdBy: 'app:LIFECYCLE',
    });
    const runId = ids.next('run');
    const { job } = await jobs.recordIntent(tx, tenantA, {
      id: ids.next('ijb'),
      connectionId: connection.id,
      adapterKey: 'adapter:jira-work-items',
      adapterVersion: '1.0.0',
      operation: 'jira.issue.create',
      idempotencyKey: `ik1:${'1'.repeat(64)}`,
      requestHash: `sha256:${'a'.repeat(64)}`,
      intent: { ruleKey: 'containment' },
      principalMode: 'APP',
      originModule: 'runtime',
      originAggregateType: 'execution_run',
      originAggregateId: runId,
      correlationId: ids.next('cor'),
    });
    const { link } = await links.linkIssue(tx, tenantA, {
      id: ids.next('ilk'),
      runId,
      linkRole: 'WORK_ITEM',
      jiraIssueId: '10042',
      createdByJobId: job.id,
      createdBy: 'job:integration.dispatch',
    });
    await health.record(tx, tenantA, {
      connectionId: connection.id,
      checkKey: 'reachability',
      adapterKey: 'adapter:jira-work-items',
      status: 'HEALTHY',
      lastCheckedAt: START,
      lastSuccessAt: START,
      lastFailureAt: null,
      consecutiveFailures: 0,
      checkedBy: 'SCHEDULED',
    });
    return {
      connectionId: connection.id,
      jobId: job.id,
      key: {
        connectionId: connection.id,
        operation: job.operation,
        idempotencyKey: job.idempotencyKey,
      },
      originId: runId,
      linkId: link.id,
      runId,
      issueId: link.jiraIssueId,
    };
  });
}

/** Every lookup of tenant A's rows that tenant B's transaction can make. */
function whatTenantBSees(a: TenantARows) {
  return inTenant(tenantB, async (tx) => ({
    connection: await connections.findById(tx, a.connectionId),
    lockedConnection: await connections.lock(tx, a.connectionId),
    connectionByKey: await connections.findByAdapterKey(tx, tenantB, 'adapter:jira-work-items'),
    job: await jobs.findById(tx, a.jobId),
    lockedJob: await jobs.lock(tx, a.jobId),
    jobByKey: await jobs.findByIdempotencyKey(tx, tenantB, a.key),
    claimed: await jobs.claimNextDue(tx, tenantB),
    jobsOfOrigin: await jobs.listByOrigin(tx, tenantB, 'execution_run', a.originId),
    link: await links.findById(tx, a.linkId),
    lockedLink: await links.lock(tx, a.linkId),
    liveLink: await links.findLive(tx, tenantB, {
      runId: a.runId,
      jiraIssueId: a.issueId,
      linkRole: 'WORK_ITEM',
    }),
    linksOfIssue: await links.liveLinksByIssue(tx, tenantB, a.issueId),
    linksOfRun: await links.liveLinksByRun(tx, tenantB, a.runId),
    check: await health.find(tx, tenantB, a.connectionId, 'reachability'),
    checks: await health.listByConnection(tx, tenantB, a.connectionId),
  }));
}

const NOTHING = {
  connection: null,
  lockedConnection: null,
  connectionByKey: null,
  job: null,
  lockedJob: null,
  jobByKey: null,
  claimed: null,
  jobsOfOrigin: [],
  link: null,
  lockedLink: null,
  liveLink: null,
  linksOfIssue: [],
  linksOfRun: [],
  check: null,
  checks: [],
};

/** Tenant A's rows as the superuser sees them. */
const rowsOfA = async () =>
  Promise.all(
    TABLES.map((table) =>
      tdb.postgres.sql(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY 1`),
    ),
  );

let a: TenantARows;

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = await provisionTenant('cloud-a');
  tenantB = await provisionTenant('cloud-b');
  a = await seedTenantA();
});

describe('S15-AC-030: tenant B and tenant A integration rows', () => {
  it('tenant B finds, locks and claims none of them (application predicate and RLS)', async () => {
    const before = await rowsOfA();
    expect(await whatTenantBSees(a)).toEqual(NOTHING);
    expect(await rowsOfA()).toEqual(before);
    expect(await inTenant(tenantA, (tx) => jobs.findById(tx, a.jobId))).toMatchObject({
      id: a.jobId,
      status: 'INTENT_RECORDED',
    });
  });

  it('the application predicate alone hides them when RLS is off', async () => {
    await tdb.postgres.sql(
      TABLES.map((table) => `ALTER TABLE public.${table} DISABLE ROW LEVEL SECURITY;`).join('\n'),
    );
    const leaked = await tdb.postgres.sql<{ n: number }>(
      `SET app.tenant_id = '${tenantB}'; SELECT count(*)::int AS n FROM public.integration_jobs`,
      [],
      'pos_app',
    );
    expect(leaked).toEqual([{ n: 1 }]);

    const before = await rowsOfA();
    expect(await whatTenantBSees(a)).toEqual(NOTHING);
    expect(await rowsOfA()).toEqual(before);
  });

  it('tenant B cannot update them and links the same issue as its own row', async () => {
    await expect(
      inTenant(tenantB, async (tx) => {
        await jobs.lock(tx, a.jobId);
        return jobs.update(tx, a.jobId, 1, { status: 'FAILED_PERMANENT' });
      }),
    ).rejects.toMatchObject({ invariant: 'repo.update_unlocked' });

    const own = await inTenant(tenantB, (tx) =>
      links.linkIssue(tx, tenantB, {
        id: ids.next('ilk'),
        runId: a.runId,
        linkRole: 'WORK_ITEM',
        jiraIssueId: a.issueId,
        createdBy: 'job:integration.dispatch',
      }),
    );
    expect(own.replayed).toBe(false);
    expect(own.link.tenantId).toBe(tenantB);
    expect(own.link.id).not.toBe(a.linkId);
  });

  it('RLS refuses a caller that names another tenant', async () => {
    const error: unknown = await inTenant(tenantB, (tx) =>
      links.linkIssue(tx, tenantA, {
        id: ids.next('ilk'),
        runId: ids.next('run'),
        linkRole: 'WORK_ITEM',
        jiraIssueId: '10043',
        createdBy: 'job:integration.dispatch',
      }),
    ).catch((e: unknown) => e);
    expect(mapPgError(error)).toMatchObject({
      code: 'INTERNAL_ERROR',
      invariant: 'pg.rls_violation',
      security: true,
    });
    expect(
      await inTenant(tenantB, (tx) => jobs.findByIdempotencyKey(tx, tenantA, a.key)),
    ).toBeNull();
  });

  it("tenant B cannot record a job on tenant A's connection", async () => {
    const error: unknown = await inTenant(tenantB, (tx) =>
      jobs.recordIntent(tx, tenantB, {
        id: ids.next('ijb'),
        connectionId: a.connectionId,
        adapterKey: 'adapter:jira-work-items',
        adapterVersion: '1.0.0',
        operation: 'jira.issue.create',
        idempotencyKey: `ik1:${'2'.repeat(64)}`,
        requestHash: `sha256:${'b'.repeat(64)}`,
        intent: { ruleKey: 'containment' },
        principalMode: 'APP',
        originModule: 'runtime',
        originAggregateType: 'execution_run',
        originAggregateId: ids.next('run'),
        correlationId: ids.next('cor'),
      }),
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: '23503', constraint: 'integration_jobs_connection_fk' });
  });
});
