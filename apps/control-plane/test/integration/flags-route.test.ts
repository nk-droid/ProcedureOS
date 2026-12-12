import { Writable } from 'node:stream';
import type { TenantId } from '@procedureos/contracts';
import {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
  FlagRegistry,
  KernelAuditWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
  defineCommand,
  defineFlag,
  featureFlagLock,
  setFeatureFlagCommand,
} from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeAuthorizationService,
  FakeTenantResolver,
  FitSigner,
  FixedClock,
  createTestDatabase,
} from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { commandTelemetry, composeCommands } from '../../src/composition/commands.js';
import { checkFlagReferences, composeFlags, flagTelemetry } from '../../src/composition/flags.js';
import type { ComposedFlags } from '../../src/composition/flags.js';
import { composeQueries } from '../../src/composition/queries.js';
import { ContextBuilder } from '../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../src/kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../src/kernel/fit/verify-fit.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../src/kernel/http/server.js';
import type { KernelServer } from '../../src/kernel/http/server.js';
import { accountPseudonymizer, createLogger } from '../../src/kernel/logging.js';
import { registryRecorder } from '../../src/kernel/metrics.js';

/**
 * T02-021: `POST /v1/cmd/setFeatureFlag` and `POST /v1/query/listFeatureFlags` as `main-api.ts`
 * composes them, over a migrated database: the override, its listing, the gate it opens once the
 * cache hears `pos_flags`, and the rejections the contract names (S02-AC-045).
 */
const NOW = '2026-12-11T10:00:00.000Z';
const clock = new FixedClock(NOW);
const ids = new UlidGenerator();
const TENANT: TenantId = ids.next('tnt');
const SALT = new Secret(new Uint8Array(32).fill(7));
const GATE = 'pos.x.enabled';
const REASON = 'Pilot on line 4 this week';
const ON = { type: 'boolean', enabled: true } as const;

const definitions = new FlagRegistry()
  .register(
    defineFlag({
      key: GATE,
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'Gates gatedProbe',
    }),
  )
  .seal();

const gatedProbe = defineCommand({
  name: 'gatedProbe',
  payload: z.strictObject({}),
  result: z.strictObject({ ran: z.boolean() }),
  permission: 'procedure.author',
  flag: GATE,
  handler: () => Promise.resolve({ result: { ran: true }, revisions: {} }),
});

let tdb: TestDatabase;
let signer: FitSigner;
let flags: ComposedFlags;
let app: KernelServer;
const logLines: string[] = [];
const metrics = new Registry();

function sink(): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString('utf8'));
      callback();
    },
  });
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  signer = await FitSigner.start({ clock });
  const logger = createLogger({ level: 'info' }, sink());
  flags = composeFlags({
    definitions,
    db: tdb.db,
    clock,
    telemetry: flagTelemetry(registryRecorder(metrics), logger),
  });
  const payloads = new AuditPayloadRegistry();
  const audit = new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true });
  const registry = new CommandRegistry()
    .register(setFeatureFlagCommand({ flags: definitions, payloads }))
    .register(gatedProbe)
    .seal();
  const locks = new AggregateLockRegistry();
  locks.register(featureFlagLock);
  const authz = new FakeAuthorizationService()
    .allow('tenant.settings.manage')
    .allow('procedure.author');
  const commands = composeCommands({
    registry,
    tasks: new TaskRegistry().seal(),
    locks,
    db: tdb.db,
    flags: flags.reader,
    authz,
    audit,
    clock,
    ids,
    pseudonymSalt: SALT,
    hooks: commandTelemetry(registryRecorder(metrics), logger, () => undefined),
  });
  const noModule = () => Promise.reject(new Error('not composed in this test'));
  const queries = composeQueries({
    info: { version: '0.0.0-dev', buildSha: 'abc1234'.padEnd(40, '0'), environment: 'development' },
    db: tdb.db,
    flags: flags.reader,
    flagDefinitions: definitions,
    authz,
    capabilities: { getMyCapabilities: noModule },
    roleMappings: { previewRoleMapping: noModule },
    audit,
    cursorKeys: new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(3) }]),
    clock,
    onInvariant: () => undefined,
  });
  checkFlagReferences({ definitions, commands: registry, queries: queries.registry });
  await flags.changes.start();
  app = buildServer({
    build: { version: '0.0.0-dev', buildSha: 'abc1234'.padEnd(40, '0') },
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
      surfaces: new SurfaceRegistry(S01_SURFACES),
      tenants: new FakeTenantResolver().bind(
        {
          cloudId: FIT_TEST.cloudId,
          environmentId: FIT_TEST.environmentId,
          installationId: FIT_TEST.installationId,
        },
        TENANT,
      ),
      clock,
      positiveTtlMs: 0,
      negativeTtlMs: 0,
    }),
    commands: commands.dispatcher,
    queries: queries.dispatcher,
    pseudonymize: accountPseudonymizer(SALT),
    lag: { lagMs: () => 0 },
    logger,
    limits: DEFAULT_HTTP_LIMITS,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await flags.changes.close();
  await signer.stop();
  await tdb.stop();
});

let keys = 0;
const envelope = (command: string, payload: Record<string, unknown>, extra: object = {}) => {
  keys += 1;
  return {
    command,
    schemaVersion: '1',
    commandId: ids.next('cor').slice(4),
    idempotencyKey: `flags-route-key-${String(keys)}`,
    payload,
    ...extra,
  };
};

async function post(path: string, body: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: path,
    headers: { authorization: `Bearer ${await signer.sign()}` },
    payload: body,
  });
}

const command = (name: string, payload: Record<string, unknown>, extra: object = {}) =>
  post(`/v1/cmd/${name}`, envelope(name, payload, extra));

const listFlags = () =>
  post('/v1/query/listFeatureFlags', {
    query: 'listFeatureFlags',
    schemaVersion: '1',
    params: {},
  });

describe('feature flags over HTTP (T02-021)', () => {
  it('sets an override, lists it, and opens the gate once the cache hears pos_flags', async () => {
    const closed = await command('gatedProbe', {});
    expect(closed.statusCode).toBe(412);
    expect(closed.json()).toMatchObject({
      ok: false,
      error: {
        code: 'PRECONDITION_FAILED',
        messageKey: 'pos.error.featureDisabled',
        remediation: { kind: 'CONTACT_ROLE', roleKey: 'tenant.admin' },
      },
    });

    const set = await command('setFeatureFlag', { key: GATE, value: ON, reason: REASON });
    expect(set.statusCode).toBe(200);
    const { flagId } = set.json<{ result: { flagId: string } }>().result;
    expect(set.json()).toMatchObject({
      ok: true,
      result: { flagId: expect.stringMatching(/^ffl_/) as string, revision: 1 },
      revisions: { [`feature_flag:${flagId}`]: 1 },
    });
    const [row] = await tdb.postgres.sql<{ updated_by: string }>(
      'SELECT updated_by FROM kernel.feature_flags WHERE id = $1',
      [flagId],
    );
    expect(row?.updated_by).toBe(`user:${FIT_TEST.accountId}`);
    const audits = await tdb.postgres.sql<{ kind: string; action: string }>(
      'SELECT kind, action FROM kernel.audit_events WHERE correlation_id = $1 ORDER BY seq',
      [set.headers['x-pos-correlation-id']],
    );
    expect(audits).toEqual([
      { kind: 'COMMAND', action: 'setFeatureFlag' },
      { kind: 'ADMIN', action: 'kernel.flag.set' },
    ]);

    const listed = await listFlags();
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      ok: true,
      result: {
        items: [
          {
            key: GATE,
            type: 'boolean',
            effective: ON,
            source: 'TENANT',
            flagId,
            revision: 1,
            owner: 'S02',
            description: 'Gates gatedProbe',
          },
        ],
      },
    });

    // The clock stands still: only the notification can evict the cached `false`.
    await expect.poll(async () => (await command('gatedProbe', {})).statusCode).toBe(200);
    expect(await metrics.getSingleMetricAsString('pos_flag_cache_listener_up')).toContain(
      'pos_flag_cache_listener_up 1',
    );
    expect(logLines.some((line) => line.includes('"flagKey":"pos.x.enabled"'))).toBe(true);
  });

  it('answers an unknown key with UNKNOWN_FLAG and a stale revision with a conflict', async () => {
    const unknown = await command('setFeatureFlag', {
      key: 'pos.not.defined',
      value: ON,
      reason: REASON,
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_FAILED',
        fieldErrors: [{ path: 'payload.key', code: 'UNKNOWN_FLAG' }],
      },
    });

    const [current] = await tdb.postgres.sql<{ id: string; revision: string }>(
      'SELECT id, revision::text AS revision FROM kernel.feature_flags WHERE tenant_id = $1',
      [TENANT],
    );
    const id = current?.id ?? '';
    const updated = await command(
      'setFeatureFlag',
      { key: GATE, value: { type: 'boolean', enabled: false }, reason: REASON },
      { expected: [{ aggregate: 'feature_flag', id, revision: Number(current?.revision) }] },
    );
    expect(updated.json()).toMatchObject({ ok: true, result: { flagId: id, revision: 2 } });

    const stale = await command(
      'setFeatureFlag',
      { key: GATE, value: null, reason: REASON },
      { expected: [{ aggregate: 'feature_flag', id, revision: 1 }] },
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT_STALE_REVISION', remediation: { kind: 'REFRESH' } },
    });
  });
});
