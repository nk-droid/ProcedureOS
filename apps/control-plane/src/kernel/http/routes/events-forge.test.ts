import { Writable } from 'node:stream';
import type { TenantId, TrustedContext, UnboundContext } from '@procedureos/contracts';
import { ForgeEventRegistry, Secret, TaskRegistry, parseForgeEvent } from '@procedureos/kernel';
import type {
  ForgeEventIngress,
  ForgeEventKind,
  ForgeEventOutcome,
  LifecycleInstallation,
} from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeTenantResolver,
  FitSigner,
  FixedClock,
  testForgeEventKind,
  testForgeEventTask,
} from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ContextBuilder } from '../../fit/context-builder.js';
import { JwksCache } from '../../fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../fit/surface-registry.js';
import { createFitVerifier } from '../../fit/verify-fit.js';
import { createLogger, telemetryPseudonyms } from '../../logging.js';
import { registryRecorder } from '../../metrics.js';
import { NO_ROUTES } from '../dispatch.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../server.js';
import type { KernelServer } from '../server.js';

/**
 * T02-038: `POST /v1/events/forge/{eventKind}` over a scripted ingress (S02 design §4.1, §5.11;
 * S02-DR-095). The ledger and the jobs are proven against PostgreSQL in the integration suites.
 */
const clock = new FixedClock('2026-12-12T09:00:00.000Z');
const TENANT = 'tnt_01JF0000000000000000000000' as TenantId;
const INBOUND = 'ibe_01JF0000000000000000000009';
const KEY = {
  cloudId: FIT_TEST.cloudId,
  environmentId: FIT_TEST.environmentId,
  installationId: FIT_TEST.installationId,
};
const TRIGGER = { key: 'pos-page-trigger', type: 'confluence:trigger' };
const LIFECYCLE = { key: 'pos-lifecycle', type: 'jira:lifecycle' };
const PAGE = { pageId: '42', version: 3 };

const registry = new ForgeEventRegistry()
  .registerForgeEventKind(testForgeEventKind())
  .registerLifecycleKind({
    kind: 'lifecycle-installed',
    schema: z.strictObject({ appVersion: z.string().max(20) }),
    dedupeKey: () => undefined,
    handle: () => Promise.resolve(),
  })
  .seal(new TaskRegistry().register(testForgeEventTask()).seal());

type Call =
  | { readonly path: 'receive'; readonly context: TrustedContext; readonly body: unknown }
  | {
      readonly path: 'lifecycle';
      readonly context: UnboundContext;
      readonly installation: LifecycleInstallation;
      readonly body: unknown;
    };

/** Validates like the real ingress, then answers `answer` (default: accepted). */
class ScriptedIngress implements Pick<ForgeEventIngress, 'receive' | 'receiveLifecycle'> {
  calls: Call[] = [];
  answer: ForgeEventOutcome | null = null;

  receive(context: TrustedContext, kind: ForgeEventKind, body: unknown) {
    this.calls.push({ path: 'receive', context, body });
    return Promise.resolve(this.#outcome(kind, body, context.tenantId));
  }

  receiveLifecycle(
    context: UnboundContext,
    installation: LifecycleInstallation,
    kind: ForgeEventKind,
    body: unknown,
  ) {
    this.calls.push({ path: 'lifecycle', context, installation, body });
    return Promise.resolve(this.#outcome(kind, body, TENANT));
  }

  #outcome(kind: ForgeEventKind, body: unknown, tenantId: TenantId): ForgeEventOutcome {
    const parsed = parseForgeEvent(kind, body);
    if (!parsed.ok) return { result: 'REJECTED', fieldErrors: parsed.fieldErrors };
    return (
      this.answer ?? {
        result: 'ACCEPTED',
        receipt: { tenantId, inboundId: INBOUND, duplicate: false, deliveryCount: 1 },
      }
    );
  }
}

const logLines: Record<string, unknown>[] = [];
const sink = new Writable({
  write(chunk: Buffer, _enc, cb) {
    logLines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
    cb();
  },
});

let signer: FitSigner;
let app: KernelServer;
let tenants: FakeTenantResolver;
let ingress: ScriptedIngress;
let metrics: Registry;
let invalidated: string[];

const post = async (
  kind: string,
  body: unknown,
  module: { key: string; type: string } = TRIGGER,
  raw?: string,
) => {
  const token = await signer.sign({ principal: null, app: { module } });
  const res = await app.inject({
    method: 'POST',
    url: `/v1/events/forge/${kind}`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: raw ?? JSON.stringify(body),
  });
  return { status: res.statusCode, body: res.json<Record<string, unknown>>() };
};

const counter = async (name: string) =>
  (await metrics.getSingleMetric(name)?.get())?.values.map((v) => [v.labels, v.value]) ?? [];

beforeAll(async () => {
  signer = await FitSigner.start({ clock });
});

afterAll(async () => {
  await signer.stop();
});

afterEach(async () => {
  await app.close();
});

beforeEach(async () => {
  tenants = new FakeTenantResolver().bind(KEY, TENANT);
  ingress = new ScriptedIngress();
  metrics = new Registry();
  invalidated = [];
  logLines.length = 0;
  const contextBuilder = new ContextBuilder({
    surfaces: new SurfaceRegistry([
      ...S01_SURFACES,
      {
        moduleKey: TRIGGER.key,
        surface: 'PRODUCT_TRIGGER',
        principal: 'APP',
        appReason: 'PRODUCT_TRIGGER',
      },
      { moduleKey: LIFECYCLE.key, surface: 'LIFECYCLE', principal: 'APP', appReason: 'LIFECYCLE' },
    ]),
    tenants,
    clock,
    positiveTtlMs: 60_000,
    negativeTtlMs: 0,
  });
  const invalidate = contextBuilder.invalidate.bind(contextBuilder);
  contextBuilder.invalidate = (key) => {
    invalidated.push(key?.installationId ?? '*');
    invalidate(key);
  };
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
    contextBuilder,
    commands: NO_ROUTES,
    queries: NO_ROUTES,
    events: { registry, ingress },
    pseudonymize: telemetryPseudonyms(new Secret(new Uint8Array(32).fill(7))),
    lag: { lagMs: () => 0 },
    logger: createLogger({ level: 'info' }, sink),
    limits: DEFAULT_HTTP_LIMITS,
    metrics: registryRecorder(metrics, { inbound_kind: registry.kinds() }),
  });
  await app.ready();
});

describe('product events', () => {
  it('answers a new event 202 with the tenant context from the FIT (S02-DR-095)', async () => {
    const res = await post('test-page-updated', PAGE);
    expect(res).toEqual({
      status: 202,
      body: {
        ok: true,
        result: { accepted: true, duplicate: false },
        correlationId: expect.stringMatching(/^cor_/) as string,
      },
    });
    expect(ingress.calls).toEqual([
      {
        path: 'receive',
        context: expect.objectContaining({
          tenantId: TENANT,
          surface: 'PRODUCT_TRIGGER',
          principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' },
        }) as TrustedContext,
        body: PAGE,
      },
    ]);
    expect(logLines.find((line) => line['msg'] === 'event.received')).toMatchObject({
      eventKind: 'test-page-updated',
      inboundId: INBOUND,
      tenantId: TENANT,
      result: 'ACCEPTED',
      count: 1,
    });
    expect(await counter('pos_inbound_events_total')).toContainEqual([
      { source: 'FORGE_EVENT', event_kind: 'test-page-updated', result: 'ACCEPTED' },
      1,
    ]);
  });

  it('answers a redelivery 200 with duplicate: true (S02-AC-034)', async () => {
    ingress.answer = {
      result: 'DUPLICATE',
      receipt: { tenantId: TENANT, inboundId: INBOUND, duplicate: true, deliveryCount: 2 },
    };
    const res = await post('test-page-updated', PAGE);
    expect(res.status).toBe(200);
    expect(res.body['result']).toEqual({ accepted: true, duplicate: true });
    expect(await counter('pos_inbound_events_total')).toContainEqual([
      { source: 'FORGE_EVENT', event_kind: 'test-page-updated', result: 'DUPLICATE' },
      1,
    ]);
  });

  it('refuses an invalid payload with 400, a security log and no value echoed', async () => {
    const res = await post('test-page-updated', { pageId: '<img src=x>', version: 3, extra: 1 });
    expect(res.status).toBe(400);
    expect(res.body['error']).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [
        expect.objectContaining({ path: 'pageId', code: 'INVALID_FORMAT' }),
        expect.objectContaining({ path: 'extra', code: 'UNRECOGNIZED_KEY' }),
      ],
    });
    const security = logLines.find((line) => line['msg'] === 'security.invalid_event_payload');
    expect(security).toMatchObject({
      level: 'warn',
      eventKind: 'test-page-updated',
      route: '/v1/events/forge/:eventKind',
      fieldErrorPaths: [
        expect.objectContaining({ path: 'pageId', code: 'INVALID_FORMAT' }),
        expect.objectContaining({ path: 'extra', code: 'UNRECOGNIZED_KEY' }),
      ],
    });
    expect(JSON.stringify(logLines)).not.toContain('<img');
    expect(JSON.stringify(res.body)).not.toContain('<img');
    expect(await counter('pos_inbound_events_total')).toContainEqual([
      { source: 'FORGE_EVENT', event_kind: 'test-page-updated', result: 'REJECTED' },
      1,
    ]);
    expect(await counter('pos_security_signals_total')).toContainEqual([
      { signal: 'INVALID_EVENT_PAYLOAD' },
      1,
    ]);
  });

  it('refuses malformed JSON and bodies over 64 KiB before the ingress', async () => {
    const malformed = await post('test-page-updated', null, TRIGGER, '{"pageId": ');
    const big = await post('test-page-updated', { ...PAGE, pad: 'x'.repeat(64 * 1024) });
    expect([malformed.status, big.status]).toEqual([400, 400]);
    expect(big.body['error']).toMatchObject({
      fieldErrors: [expect.objectContaining({ code: 'PAYLOAD_TOO_LARGE' })],
    });
    expect(ingress.calls).toEqual([]);
  });

  it('answers 401 for an event of an uninstalled tenant, before reading the body', async () => {
    tenants.unbind(KEY);
    const res = await post('test-page-updated', PAGE);
    expect(res.status).toBe(401);
    expect(res.body['error']).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(ingress.calls).toEqual([]);
  });

  it('refuses an event posted from another surface, such as a page (403)', async () => {
    const res = await post('test-page-updated', PAGE, {
      key: FIT_TEST.moduleKey,
      type: FIT_TEST.moduleType,
    });
    // A page acts for a user: its token must name one.
    expect(res.status).toBe(401);

    const token = await signer.sign();
    const asUser = await app.inject({
      method: 'POST',
      url: '/v1/events/forge/test-page-updated',
      headers: { authorization: `Bearer ${token}` },
      payload: PAGE,
    });
    expect(asUser.statusCode).toBe(403);
    expect(ingress.calls).toEqual([]);
    expect(logLines.find((line) => line['msg'] === 'security.event_surface_refused')).toMatchObject(
      { eventKind: 'test-page-updated', surface: 'UI_GLOBAL_PAGE' },
    );
  });

  it('answers an unregistered kind 404 after authentication only', async () => {
    expect((await post('unknown-kind', PAGE)).status).toBe(404);
    const anonymous = await app.inject({
      method: 'POST',
      url: '/v1/events/forge/unknown-kind',
      payload: PAGE,
    });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('lifecycle events (PA-S02-05)', () => {
  it('reaches the lifecycle ingress unbound, without resolving the installation', async () => {
    tenants.fail();
    const res = await post('lifecycle-installed', { appVersion: '1.0.0' }, LIFECYCLE);
    expect(res.status).toBe(202);
    expect(tenants.calls).toBe(0);
    const [call] = ingress.calls;
    expect(call).toMatchObject({
      path: 'lifecycle',
      context: { surface: 'LIFECYCLE', principal: { type: 'APP', reason: 'LIFECYCLE' } },
      installation: {
        ...KEY,
        appId: FIT_TEST.appId,
        moduleType: LIFECYCLE.type,
      },
    });
    expect(call?.context).not.toHaveProperty('tenantId');
    // The installation's cached resolution is dropped: the next request sees the new tenant.
    expect(invalidated).toEqual([KEY.installationId]);
  });

  it('answers 401 when the handler binds no tenant', async () => {
    ingress.answer = { result: 'REFUSED' };
    const res = await post('lifecycle-installed', { appVersion: '1.0.0' }, LIFECYCLE);
    expect(res.status).toBe(401);
    expect(invalidated).toEqual([]);
  });

  it('accepts lifecycle kinds from the LIFECYCLE surface only', async () => {
    const res = await post('lifecycle-installed', { appVersion: '1.0.0' }, TRIGGER);
    expect(res.status).toBe(403);
    expect(ingress.calls).toEqual([]);
  });
});
