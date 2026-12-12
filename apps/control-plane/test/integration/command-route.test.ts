import { Writable } from 'node:stream';
import type { TenantId } from '@procedureos/contracts';
import {
  AuditPayloadRegistry,
  CommandRegistry,
  KernelAuditWriter,
  Secret,
  TaskRegistry,
  UlidGenerator,
  defineCommand,
} from '@procedureos/kernel';
import {
  FIT_TEST,
  FakeAuthorizationService,
  FakeFlagReader,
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
import { ContextBuilder } from '../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../src/kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../src/kernel/fit/verify-fit.js';
import { IDEMPOTENT_REPLAY_HEADER } from '../../src/kernel/http/command-dispatcher.js';
import { NO_ROUTES } from '../../src/kernel/http/dispatch.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../src/kernel/http/server.js';
import type { KernelServer } from '../../src/kernel/http/server.js';
import { createLogger, telemetryPseudonyms } from '../../src/kernel/logging.js';
import { registryRecorder } from '../../src/kernel/metrics.js';

/**
 * T02-018/019: `POST /v1/cmd/{name}` through the composed command bus on a migrated database:
 * commit, replay header, and rejections recorded as `REJECTION` rows and `CommandRejected` events.
 */
const NOW = '2026-12-11T10:00:00.000Z';
const clock = new FixedClock(NOW);
const ids = new UlidGenerator();
const TENANT: TenantId = ids.next('tnt');
const SALT = new Secret(new Uint8Array(32).fill(7));
const CANARY = 'CANARY-51c9';

const noteProbe = defineCommand({
  name: 'noteProbe',
  payload: z.strictObject({ note: z.string().max(20) }),
  result: z.strictObject({ noted: z.boolean() }),
  permission: 'procedure.author',
  handler: () => Promise.resolve({ result: { noted: true }, revisions: {} }),
});

let tdb: TestDatabase;
let signer: FitSigner;
let app: KernelServer;
const logLines: string[] = [];
const metrics = new Registry();

beforeAll(async () => {
  tdb = await createTestDatabase();
  signer = await FitSigner.start({ clock });
  const commands = composeCommands({
    registry: new CommandRegistry().register(noteProbe).seal(),
    tasks: new TaskRegistry().seal(),
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz: new FakeAuthorizationService().allow('procedure.author'),
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    clock,
    ids,
    pseudonymSalt: SALT,
    hooks: commandTelemetry(
      registryRecorder(metrics, { command: ['noteProbe'] }),
      createLogger({ level: 'info' }, sink()),
      () => undefined,
    ),
  });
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
    queries: NO_ROUTES,
    pseudonymize: telemetryPseudonyms(SALT),
    lag: { lagMs: () => 0 },
    logger: createLogger({ level: 'info' }, sink()),
    limits: DEFAULT_HTTP_LIMITS,
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await signer.stop();
  await tdb.stop();
});

function sink(): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString('utf8'));
      callback();
    },
  });
}

let keys = 0;
const envelope = (command: string, payload: Record<string, unknown>) => {
  keys += 1;
  return {
    command,
    schemaVersion: '1',
    commandId: ids.next('cor').slice(4),
    idempotencyKey: `route-key-${String(keys)}`,
    payload,
  };
};

async function post(name: string, body: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/v1/cmd/${name}`,
    headers: { authorization: `Bearer ${await signer.sign()}` },
    payload: body,
  });
}

const rows = (correlationId: unknown) =>
  Promise.all([
    tdb.postgres.sql<{ kind: string; action: string; rejection_stage: string | null }>(
      'SELECT kind, action, rejection_stage FROM kernel.audit_events WHERE correlation_id = $1',
      [correlationId],
    ),
    tdb.postgres.sql<{ event_type: string; envelope: { data: Record<string, unknown> } }>(
      'SELECT event_type, envelope FROM kernel.outbox_events WHERE correlation_id = $1',
      [correlationId],
    ),
  ]);

describe('POST /v1/cmd/{commandName}', () => {
  it('commits a command and replays it with the replay header (S02-DR-042)', async () => {
    const body = envelope('noteProbe', { note: 'hello' });

    const first = await post('noteProbe', body);
    const again = await post('noteProbe', body);

    expect(first.statusCode).toBe(200);
    const correlationId = first.headers['x-pos-correlation-id'];
    expect(first.json()).toEqual({
      ok: true,
      result: { noted: true },
      correlationId,
      revisions: {},
    });
    expect(first.headers[IDEMPOTENT_REPLAY_HEADER]).toBeUndefined();
    expect(again.statusCode).toBe(200);
    expect(again.headers[IDEMPOTENT_REPLAY_HEADER]).toBe('true');
    expect(again.json()).toEqual(first.json());
    const [audits] = await rows(correlationId);
    expect(audits.map((row) => [row.kind, row.action])).toEqual([['COMMAND', 'noteProbe']]);
    expect(await metrics.getSingleMetricAsString('pos_idempotency_replays_total')).toContain(
      'pos_idempotency_replays_total{command="noteProbe"} 1',
    );
  });

  it('records a validation failure without payload values (S02-AC-007, 047)', async () => {
    const response = await post('noteProbe', envelope('noteProbe', { note: CANARY.repeat(3) }));

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ ok: false, error: { code: 'VALIDATION_FAILED' } });
    const [audits, events] = await rows(response.headers['x-pos-correlation-id']);
    expect(audits).toEqual([{ kind: 'REJECTION', action: 'noteProbe', rejection_stage: 'S4' }]);
    expect(events.map((event) => event.event_type)).toEqual(['CommandRejected']);
    expect(events[0]?.envelope.data).toMatchObject({ command: 'noteProbe', stage: 'S4' });
    expect(JSON.stringify([audits, events, logLines])).not.toContain(CANARY);
    expect(logLines.some((line) => line.includes('"msg":"command.rejected"'))).toBe(true);
  });

  it("records an unregistered name as an 'unknown' rejection and answers 404", async () => {
    const response = await post('noSuchCommand', envelope('noSuchCommand', {}));

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const [audits, events] = await rows(response.headers['x-pos-correlation-id']);
    expect(audits).toEqual([{ kind: 'REJECTION', action: 'unknown', rejection_stage: 'S3' }]);
    expect(events[0]?.envelope.data).toMatchObject({ command: 'unknown', stage: 'S3' });
  });
});
