import { Writable } from 'node:stream';
import type { AddressInfo } from 'node:net';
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
  CANARY_TEXT_STYLES,
  Canaries,
  FIT_TEST,
  FakeAuthorizationService,
  FakeFlagReader,
  FakeTenantResolver,
  FitSigner,
  FixedClock,
  assertNoCanary,
  canaryAuthorization,
  canaryForwardedTokens,
  canaryHeaders,
  canaryText,
  createTestDatabase,
  startTestTracing,
} from '@procedureos/kernel/testing';
import type { CanaryTextStyle, TestDatabase, TestTracing } from '@procedureos/kernel/testing';
import fc from 'fast-check';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { commandTelemetry, composeCommands } from '../../src/composition/commands.js';
import { ContextBuilder } from '../../src/kernel/fit/context-builder.js';
import { JwksCache } from '../../src/kernel/fit/jwks-cache.js';
import { S01_SURFACES, SurfaceRegistry } from '../../src/kernel/fit/surface-registry.js';
import { createFitVerifier } from '../../src/kernel/fit/verify-fit.js';
import { NO_ROUTES } from '../../src/kernel/http/dispatch.js';
import { DEFAULT_HTTP_LIMITS, buildServer } from '../../src/kernel/http/server.js';
import type { KernelServer } from '../../src/kernel/http/server.js';
import { createLogger, telemetryPseudonyms } from '../../src/kernel/logging.js';
import { registryRecorder } from '../../src/kernel/metrics.js';

/**
 * T02-042, the HTTP half of the redaction canary suite (S02-DR-122; S02-AC-019, S02-AC-039): real
 * requests to a listening server carry `CANARY_<uuid>` values in the headers a client controls,
 * in the forwarded Atlassian tokens (`x-forge-oauth-user`/`-system`), in a forged FIT, in the
 * query string and path, and in the payload. The sinks: every log line of the server and the bus,
 * every exported span (incoming `http`, kernel and `pg` spans, through the production tracing and
 * its export redaction), every metric series of the registry, and the audit, outbox and
 * idempotency rows the requests caused. The command's result echoes nothing, so no row is exempt.
 */

const RUNS = 80;
const NOW = '2026-12-11T10:00:00.000Z';
const clock = new FixedClock(NOW);
const ids = new UlidGenerator();
const TENANT: TenantId = ids.next('tnt');
const SALT = new Secret(new Uint8Array(32).fill(7));

const noteProbe = defineCommand({
  name: 'noteProbe',
  payload: z.strictObject({ note: z.string().max(200) }),
  result: z.strictObject({ noted: z.boolean() }),
  permission: 'procedure.author',
  handler: () => Promise.resolve({ result: { noted: true }, revisions: {} }),
});

let tdb: TestDatabase;
let signer: FitSigner;
let tracing: TestTracing;
let app: KernelServer;
let base: string;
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
  // Before the server exists: `http` is patched in place, as in the api process.
  tracing = await startTestTracing('pos-api-canary');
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
      createLogger({ level: 'debug' }, sink()),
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
    logger: createLogger({ level: 'debug' }, sink()),
    limits: DEFAULT_HTTP_LIMITS,
    metrics: registryRecorder(metrics, { command: ['noteProbe'] }),
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await app.close();
  await signer.stop();
  await tdb.stop();
  await tracing.shutdown();
});

const SCENARIOS = ['accepted', 'refusedPayload', 'unknownCommand', 'forgedFit'] as const;
type Scenario = (typeof SCENARIOS)[number];

const STATUS: Record<Scenario, number> = {
  accepted: 200,
  refusedPayload: 400,
  unknownCommand: 404,
  forgedFit: 401,
};

let keys = 0;

/** One request whose every client-controlled part carries a canary. */
async function request(scenario: Scenario, style: CanaryTextStyle, canaries: Canaries) {
  keys += 1;
  const text = (where: string) => canaryText(canaries.next('payload', where), style);
  const name = scenario === 'unknownCommand' ? canaries.next('payload', 'path') : 'noteProbe';
  const payload =
    scenario === 'refusedPayload'
      ? { note: text('payload.note').repeat(9), [canaries.next('key', 'payload.<key>')]: 1 }
      : { note: text('payload.note') };
  const authorization =
    scenario === 'forgedFit' ? canaryAuthorization(canaries) : `Bearer ${await signer.sign()}`;
  const query = encodeURIComponent(canaries.next('payload', 'query'));
  return fetch(`${base}/v1/cmd/${encodeURIComponent(name)}?probe=${query}`, {
    method: 'POST',
    headers: {
      ...canaryHeaders(canaries),
      ...canaryForwardedTokens(canaries),
      authorization,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      command: name,
      schemaVersion: '1',
      commandId: ids.next('cor').slice(4),
      idempotencyKey: `canary-http-${String(keys)}`,
      payload,
    }),
  });
}

/** The rows a request caused, every column. */
async function rows(correlationId: string) {
  const sql = tdb.postgres.sql.bind(tdb.postgres);
  const where = 'WHERE correlation_id = $1';
  const [audit, outbox, idempotency] = await Promise.all([
    sql(`SELECT * FROM kernel.audit_events ${where}`, [correlationId]),
    sql(`SELECT * FROM kernel.outbox_events ${where}`, [correlationId]),
    sql(`SELECT * FROM kernel.idempotency_records ${where}`, [correlationId]),
  ]);
  return { audit, outbox, idempotency };
}

describe('HTTP requests with canaries in headers, tokens, URL and payload', () => {
  const ledger = new Canaries();
  const seen = new Set<Scenario>();

  it(`leave no canary in any sink across ${String(RUNS)} generated requests`, async () => {
    const property = fc.asyncProperty(
      fc.constantFrom(...SCENARIOS),
      fc.constantFrom(...CANARY_TEXT_STYLES),
      async (scenario, style) => {
        const canaries = new Canaries();
        const lines = logLines.length;
        const spans = (await tracing.spans()).length;
        const response = await request(scenario, style, canaries);
        await response.text();
        expect(`${scenario} ${String(response.status)}`).toBe(
          `${scenario} ${String(STATUS[scenario])}`,
        );
        const correlationId = response.headers.get('x-pos-correlation-id') ?? '';
        // The header the client sent was not a valid ID: the server made its own.
        expect(correlationId).toMatch(/^cor_[0-9A-Z]{26}$/);
        seen.add(scenario);
        ledger.absorb(canaries);
        assertNoCanary(canaries, {
          logs: logLines.slice(lines),
          spans: await tracing.spans(spans),
          metrics: await metrics.metrics(),
          responseHeaders: [...response.headers.entries()],
          ...(await rows(correlationId)),
        });
      },
    );
    const details = await fc.check(property, {
      numRuns: RUNS,
      endOnFailure: true,
      examples: SCENARIOS.map((scenario, index): [Scenario, CanaryTextStyle] => [
        scenario,
        CANARY_TEXT_STYLES[index % CANARY_TEXT_STYLES.length] ?? 'exact',
      ]),
    });
    if (details.failed) {
      throw new Error(await fc.asyncDefaultReportMessage(details), {
        cause: details.errorInstance,
      });
    }
    expect(details.numRuns).toBe(RUNS);
    expect([...seen].sort()).toEqual([...SCENARIOS].sort());
  }, 300_000);

  it('left none anywhere: every log line, span, series and row of every request', async () => {
    const sql = tdb.postgres.sql.bind(tdb.postgres);
    assertNoCanary(ledger, {
      logs: logLines,
      spans: await tracing.spans(),
      metrics: await metrics.metrics(),
      audit: await sql('SELECT * FROM kernel.audit_events'),
      outbox: await sql('SELECT * FROM kernel.outbox_events'),
      idempotency: await sql('SELECT * FROM kernel.idempotency_records'),
    });
    // The requests did reach the sinks: server spans, and audit rows of the accepted ones.
    const spans = await tracing.spans();
    expect(spans.some((span) => span.scope.includes('instrumentation-http'))).toBe(true);
    expect(spans.some((span) => span.name === 'pos.command')).toBe(true);
    expect(logLines.some((line) => line.includes('"msg":"fit.rejected"'))).toBe(true);
  });
});
