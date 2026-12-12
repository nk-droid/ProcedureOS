import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  IAM_EVENTS,
  TENANCY_EVENTS,
  buildEventRegistry,
  sha256Canonical,
} from '@procedureos/contracts';
import type { TenantId } from '@procedureos/contracts';
import {
  KernelJobScheduler,
  KernelOutboxWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
} from '@procedureos/kernel';
import type { LifecycleEvent, ProvisioningTx } from '@procedureos/kernel';
import {
  FIT_TEST,
  FitSigner,
  FixedClock,
  TEST_FORGE_EVENT_TASK,
  createTestDatabase,
  testForgeEventKind,
  testForgeEventTask,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { composeForgeEvents } from '../../src/composition/events.js';
import { composeTenantResolver } from '../../src/composition/tenancy.js';
import { ContextBuilder } from '../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../src/kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../src/kernel/fit/verify-fit.js';
import { NO_ROUTES } from '../../src/kernel/http/dispatch.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../src/kernel/http/server.js';
import type { KernelServer } from '../../src/kernel/http/server.js';
import { createLogger, telemetryPseudonyms } from '../../src/kernel/logging.js';
import { registryRecorder } from '../../src/kernel/metrics.js';
import { completeProvisioning } from '../../src/modules/tenancy/app/provisioning.js';
import {
  productOfModuleType,
  resolutionOutcome,
  siteContextAri,
} from '../../src/modules/tenancy/domain/installation.js';
import {
  provisionInstallation,
  resolveInstallation,
} from '../../src/modules/tenancy/infra/tenancy-repository.js';

/**
 * T02-038: Forge event ingress over HTTP as `main-api.ts` composes it, on a migrated database
 * (S02 design §5.11; S02-DR-095, S02-AC-034 OFFLINE, ACC-007/INT-007 contributions, NFR-REL-003):
 * the real FIT verifier, tenant resolver (lazy provisioning), ledger and job queue. Product kinds
 * use the kernel's test kind (S15 owns the real ones); `lifecycle-installed` uses a stand-in for
 * S03's handler (T03-007) built from the tenancy resolver functions, to prove the unbound path.
 */
const NOW = '2026-12-12T09:00:00.000Z';
const clock = new FixedClock(NOW);
const ids = new UlidGenerator();
const TRIGGER = { key: 'pos-confluence-page-trigger', type: 'confluence:trigger' };
const LIFECYCLE = { key: 'pos-lifecycle', type: 'jira:lifecycleTrigger' };
const outbox = new KernelOutboxWriter({
  ids,
  events: buildEventRegistry([...TENANCY_EVENTS, ...IAM_EVENTS]),
});

const LifecyclePayload = z.strictObject({
  eventId: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9:._-]+$/)
    .optional(),
  appVersion: z.string().max(20),
});

/**
 * Stand-in for S03's `installed` handler: finds or provisions the tenant through the resolver
 * functions on the unbound handle (`LIFECYCLE_EVENT`), then binds it. An uninstalled tenant is
 * left unbound here; S03 reactivates it (S03-DR-008).
 */
const installed = {
  calls: 0,
  async handle(utx: ProvisioningTx, event: LifecycleEvent<z.output<typeof LifecyclePayload>>) {
    installed.calls += 1;
    const { installation, context } = event;
    const installationContext = siteContextAri(installation.cloudId);
    let row = await resolveInstallation(
      utx.unbound,
      installation.installationId,
      installationContext,
    );
    if (row === null) {
      const created = await provisionInstallation(utx.unbound, {
        tenantId: ids.next('tnt'),
        cloudId: installation.cloudId,
        environment: context.environment,
        dataRegion: 'aws:us-west-2',
        siteUrl: null,
        installationRowId: ids.next('ins'),
        installationId: installation.installationId,
        installationContext,
        product: productOfModuleType(installation.moduleType),
        appId: installation.appId,
        environmentId: installation.environmentId,
        appVersion: event.payload.appVersion,
        apiBaseUrl: null,
        provisionedVia: 'LIFECYCLE_EVENT',
      });
      row = { ...created, installationStatus: 'ACTIVE' as const };
    }
    const outcome = resolutionOutcome(row);
    if (outcome === 'REFUSED') return;
    const tx = await utx.bindTenant(row.tenantId);
    if (outcome === 'RESEED') {
      await completeProvisioning(
        tx,
        { ids, outbox },
        {
          tenantId: row.tenantId,
          installationId: row.installationId,
          cloudId: installation.cloudId,
          environment: context.environment,
          product: productOfModuleType(installation.moduleType),
          provisionedVia: 'LIFECYCLE_EVENT',
          context,
          now: clock.now(),
        },
      );
    }
  },
};

type Site = { readonly cloudId: string; readonly installationId: string };

let tdb: TestDatabase;
let signer: FitSigner;
let app: KernelServer;
const metrics = new Registry();
const logLines: Record<string, unknown>[] = [];
const sink = new Writable({
  write(chunk: Buffer, _enc, cb) {
    logLines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
    cb();
  },
});

const newSite = (): Site => {
  const id = randomUUID();
  return {
    cloudId: `cloud-${id.slice(0, 8)}`,
    installationId: `ari:cloud:ecosystem::installation/${id}`,
  };
};

async function post(
  site: Site,
  kind: string,
  body: unknown,
  module: { key: string; type: string } = TRIGGER,
) {
  const token = await signer.sign({
    principal: null,
    app: { installationId: site.installationId, module },
    context: { cloudId: site.cloudId },
  });
  const res = await app.inject({
    method: 'POST',
    url: `/v1/events/forge/${kind}`,
    headers: { authorization: `Bearer ${token}` },
    payload: body as Record<string, unknown>,
  });
  return {
    status: res.statusCode,
    body: res.json<{
      ok: boolean;
      result?: { accepted: boolean; duplicate: boolean };
      error?: { code: string; fieldErrors?: { path: string; code: string }[] };
    }>(),
  };
}

const tenantOf = async (site: Site): Promise<TenantId> => {
  const [row] = await tdb.postgres.sql<{ id: TenantId }>(
    'SELECT id FROM public.tenants WHERE cloud_id = $1',
    [site.cloudId],
  );
  if (row === undefined) throw new Error(`site ${site.cloudId} has no tenant`);
  return row.id;
};

type LedgerRow = {
  id: string;
  consumer_key: string;
  dedupe_key: string;
  status: string;
  delivery_count: number;
  payload: unknown;
};

const ledgerOf = (tenantId: TenantId) =>
  tdb.postgres.sql<LedgerRow>(
    `SELECT id, consumer_key, dedupe_key, status, delivery_count, payload
       FROM kernel.inbound_events WHERE tenant_id = $1 ORDER BY received_at, id`,
    [tenantId],
  );

const jobsOf = (tenantId: TenantId) =>
  tdb.postgres.sql<{ task: string; key: string; data: unknown }>(
    `SELECT t.identifier AS task, j.key, j.payload -> 'data' AS data
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE j.key LIKE $1 ORDER BY j.id`,
    [`${tenantId}:inbound:%`],
    'pos_kernel',
  );

const inboundCount = async (result: string, kind = 'test-page-updated') => {
  const values = (await metrics.getSingleMetric('pos_inbound_events_total')?.get())?.values ?? [];
  return (
    values.find((v) => v.labels['event_kind'] === kind && v.labels['result'] === result)?.value ?? 0
  );
};

beforeAll(async () => {
  tdb = await createTestDatabase();
  signer = await FitSigner.start({ clock });
  const tasks = new TaskRegistry().register(testForgeEventTask()).seal();
  const events = composeForgeEvents({
    db: tdb.db,
    scheduler: new KernelJobScheduler({ tasks, ids }),
    ids,
    tasks,
    register: (registry) => {
      registry.registerForgeEventKind(testForgeEventKind()).registerLifecycleKind({
        kind: 'lifecycle-installed',
        schema: LifecyclePayload,
        dedupeKey: (payload) => payload.eventId,
        handle: (utx, event) => installed.handle(utx, event),
      });
    },
  });
  app = buildServer({
    build: { version: '0.0.0-test', buildSha: '0'.repeat(40) },
    fitVerifier: createFitVerifier({
      keys: new JwksCache({ url: signer.jwksUrl, clock, allowInsecureHttp: true, timeoutMs: 500 }),
      clock,
      issuer: FIT_TEST.issuer,
      appId: FIT_TEST.appId,
      algorithms: ['RS256'],
      allowedEnvironmentIds: [FIT_TEST.environmentId],
      environmentType: 'development',
      clockSkewSeconds: 60,
      maxLifetimeSeconds: 3_600,
    }),
    contextBuilder: new ContextBuilder({
      surfaces: new SurfaceRegistry([
        ...S01_SURFACES,
        {
          moduleKey: TRIGGER.key,
          surface: 'PRODUCT_TRIGGER',
          principal: 'APP',
          appReason: 'PRODUCT_TRIGGER',
        },
        {
          moduleKey: LIFECYCLE.key,
          surface: 'LIFECYCLE',
          principal: 'APP',
          appReason: 'LIFECYCLE',
        },
      ]),
      tenants: composeTenantResolver({
        db: tdb.db,
        clock,
        posEnv: 'local',
        appId: FIT_TEST.appId,
        environment: 'development',
        dataRegion: 'aws:us-west-2',
        onResolverEvent: () => undefined,
      }),
      clock,
      // As in production: the lifecycle path must drop the cached "not bound" answer itself.
      positiveTtlMs: 60_000,
      negativeTtlMs: 10_000,
    }),
    commands: NO_ROUTES,
    queries: NO_ROUTES,
    events,
    pseudonymize: telemetryPseudonyms(new Secret(new Uint8Array(32).fill(7))),
    lag: { lagMs: () => 0 },
    logger: createLogger({ level: 'info' }, sink),
    limits: DEFAULT_HTTP_LIMITS,
    metrics: registryRecorder(metrics, { inbound_kind: events.registry.kinds() }),
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await signer.stop();
  await tdb.stop();
});

beforeEach(() => {
  logLines.length = 0;
  installed.calls = 0;
});

describe('product events (S02-DR-095)', () => {
  it('answers 202 then 200 duplicate, with one ledger row and one processing job (S02-AC-034)', async () => {
    const site = newSite();
    const body = { deliveryId: 'dlv-0001', pageId: '42', version: 3 };
    const accepted = await inboundCount('ACCEPTED');
    const duplicates = await inboundCount('DUPLICATE');

    const first = await post(site, 'test-page-updated', body);
    const second = await post(site, 'test-page-updated', body);

    expect(first).toMatchObject({
      status: 202,
      body: { ok: true, result: { accepted: true, duplicate: false } },
    });
    expect(second).toMatchObject({
      status: 200,
      body: { ok: true, result: { accepted: true, duplicate: true } },
    });
    // The trigger's first request provisioned the tenant lazily (S03-DR-005).
    const tenantId = await tenantOf(site);
    const rows = await ledgerOf(tenantId);
    expect(rows).toEqual([
      {
        id: expect.stringMatching(/^ibe_/) as string,
        consumer_key: 'forge:test-page-updated',
        dedupe_key: 'dlv-0001',
        status: 'RECEIVED',
        delivery_count: 2,
        payload: body,
      },
    ]);
    expect(await jobsOf(tenantId)).toEqual([
      {
        task: TEST_FORGE_EVENT_TASK,
        key: `${tenantId}:inbound:${String(rows[0]?.id)}`,
        data: { inboundId: rows[0]?.id },
      },
    ]);
    expect(await inboundCount('ACCEPTED')).toBe(accepted + 1);
    expect(await inboundCount('DUPLICATE')).toBe(duplicates + 1);
  });

  it('deduplicates by the payload hash when the platform sends no delivery ID (E-19)', async () => {
    const site = newSite();
    const body = { pageId: '7', version: 1 };
    expect((await post(site, 'test-page-updated', body)).status).toBe(202);
    expect((await post(site, 'test-page-updated', { version: 1, pageId: '7' })).status).toBe(200);
    expect((await post(site, 'test-page-updated', { pageId: '7', version: 2 })).status).toBe(202);

    const tenantId = await tenantOf(site);
    expect((await ledgerOf(tenantId)).map((row) => [row.dedupe_key, row.delivery_count])).toEqual([
      [sha256Canonical(body), 2],
      [sha256Canonical({ pageId: '7', version: 2 }), 1],
    ]);
    expect(await jobsOf(tenantId)).toHaveLength(2);
  });

  it('refuses an invalid payload with 400 and a security log, recording nothing', async () => {
    const site = newSite();
    const res = await post(site, 'test-page-updated', { pageId: 'abc', version: 1, body: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [
        expect.objectContaining({ path: 'pageId', code: 'INVALID_FORMAT' }),
        expect.objectContaining({ path: 'body', code: 'UNRECOGNIZED_KEY' }),
      ],
    });
    expect(logLines.filter((line) => line['msg'] === 'security.invalid_event_payload')).toEqual([
      expect.objectContaining({ level: 'warn', eventKind: 'test-page-updated' }),
    ]);
    const tenantId = await tenantOf(site);
    expect(await ledgerOf(tenantId)).toEqual([]);
    expect(await jobsOf(tenantId)).toEqual([]);
  });

  it('answers 401 for an event of an uninstalled tenant, recording nothing', async () => {
    const site = newSite();
    expect((await post(site, 'test-page-updated', { pageId: '1', version: 1 })).status).toBe(202);
    const tenantId = await tenantOf(site);
    await tdb.postgres.sql(
      `UPDATE public.tenants SET status = 'UNINSTALLED', uninstalled_at = now() WHERE id = $1`,
      [tenantId],
    );
    // The binding is cached for 60 s; past that, the resolver sees the uninstall.
    clock.advance(61_000);
    const refused = await post(site, 'test-page-updated', { pageId: '1', version: 2 });
    expect(refused).toMatchObject({ status: 401, body: { error: { code: 'UNAUTHENTICATED' } } });
    expect(await ledgerOf(tenantId)).toHaveLength(1);
  });
});

describe('lifecycle installed (PA-S02-05, S02-AC-005)', () => {
  it('provisions through the unbound path and records the receipt in the same transaction', async () => {
    const site = newSite();
    const res = await post(
      site,
      'lifecycle-installed',
      { eventId: 'evt-0001', appVersion: '1.4.0' },
      LIFECYCLE,
    );
    expect(res).toMatchObject({ status: 202, body: { result: { duplicate: false } } });
    expect(installed.calls).toBe(1);

    const [tenant] = await tdb.postgres.sql<{ id: TenantId; status: string; via: string }>(
      `SELECT id, status, provisioned_via AS via FROM public.tenants WHERE cloud_id = $1`,
      [site.cloudId],
    );
    // The handler provisioned it, not the resolver's lazy path.
    expect(tenant).toMatchObject({ status: 'ACTIVE', via: 'LIFECYCLE_EVENT' });
    expect(await ledgerOf(await tenantOf(site))).toMatchObject([
      {
        consumer_key: 'forge:lifecycle-installed',
        dedupe_key: 'evt-0001',
        status: 'PROCESSED',
        delivery_count: 1,
      },
    ]);
    // The installation binds the next request at once.
    expect((await post(site, 'test-page-updated', { pageId: '3', version: 1 })).status).toBe(202);
  });

  it('answers a replay as a duplicate, with one tenant and one TenantInstalled (E-20)', async () => {
    const site = newSite();
    const body = { appVersion: '1.4.0' };
    expect((await post(site, 'lifecycle-installed', body, LIFECYCLE)).status).toBe(202);
    const replay = await post(site, 'lifecycle-installed', body, LIFECYCLE);
    expect(replay).toMatchObject({ status: 200, body: { result: { duplicate: true } } });
    expect(installed.calls).toBe(2);

    const tenantId = await tenantOf(site);
    expect(await ledgerOf(tenantId)).toMatchObject([
      { dedupe_key: sha256Canonical(body), status: 'PROCESSED', delivery_count: 2 },
    ]);
    const announced = await tdb.postgres.sql(
      `SELECT id FROM kernel.outbox_events WHERE tenant_id = $1 AND event_type = 'TenantInstalled'`,
      [tenantId],
    );
    expect(announced).toHaveLength(1);
  });

  it('reaches the handler for an uninstalled tenant, whose refusal answers 401', async () => {
    const site = newSite();
    expect(
      (await post(site, 'lifecycle-installed', { appVersion: '1.0.0' }, LIFECYCLE)).status,
    ).toBe(202);
    const tenantId = await tenantOf(site);
    await tdb.postgres.sql(
      `UPDATE public.tenants SET status = 'UNINSTALLED', uninstalled_at = now() WHERE id = $1`,
      [tenantId],
    );
    const res = await post(site, 'lifecycle-installed', { appVersion: '1.0.1' }, LIFECYCLE);
    expect(res.status).toBe(401);
    expect(installed.calls).toBe(2);
    expect(await ledgerOf(tenantId)).toHaveLength(1);
  });

  it('refuses an invalid lifecycle payload before the handler runs', async () => {
    const res = await post(newSite(), 'lifecycle-installed', { appVersion: 1 }, LIFECYCLE);
    expect(res.status).toBe(400);
    expect(installed.calls).toBe(0);
  });
});
