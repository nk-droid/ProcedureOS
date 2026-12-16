import type {
  CommandEnvelope,
  PrefixedId,
  QueryEnvelope,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommandOutcome } from '../../src/pipeline/command-bus.js';
import { StageRejection } from '../../src/pipeline/rejection.js';
import {
  CANARY_TEXT_STYLES,
  Canaries,
  assertNoCanary,
  findCanaries,
  canaryText,
  plantCanaries,
} from '../../src/telemetry/canary.js';
import type { CanaryTextStyle } from '../../src/telemetry/canary.js';
import { BASE_LOG_FIELDS, KERNEL_LOG_FIELDS } from '../../src/telemetry/fields.js';
import { KernelError } from '../../src/errors/kernel-error.js';
import {
  BOARD_CONSUMER,
  CanaryHarness,
  DELIVERY_BEHAVIOURS,
  FILE_TASK,
  JOB_BEHAVIOURS,
  NOTE_FLAG,
  callerContext,
  exemptIdentity,
} from './fixtures/canary.js';
import type {
  CommandBehaviour,
  DeliveryBehaviour,
  JobBehaviour,
  NotePayload,
  QueryBehaviour,
} from './fixtures/canary.js';
import { seedProcedure } from './fixtures/command-bus.js';
import { ids } from './fixtures/jobs.js';

/**
 * T02-042: the redaction canary suite (S02-DR-122; S02-AC-019, S02-AC-039; AUD-004, INV-15,
 * NFR-MAINT-004). Generated requests carry `CANARY_<uuid>` values in every payload field (and, for
 * refusals, in payload and envelope keys), callers carry canary accountIds and installation IDs,
 * and handlers, tasks and consumers misbehave with what they were given: they throw errors and
 * non-errors quoting it, fail database statements that quote it, refuse with reasons and field
 * paths naming it, return it outside their result schema. Each run then reads every sink:
 *
 * - log lines of the kernel logger, with every telemetry hook logging all it was handed;
 * - the hooks' own arguments, i.e. what any composition could log or label;
 * - spans as an exporter receives them (kernel spans and `pg` statement spans, through the
 *   production `startTracing` and its export redaction);
 * - every metric series (labels and values);
 * - Graphile's own error and warning messages;
 * - audit, outbox, idempotency, inbound-ledger and dead-letter rows, and Graphile job rows.
 *
 * and fails on any trace of a canary (whole, upper-cased, without prefix or hyphens). Exemptions,
 * all narrow: an `identity` canary (the caller's accountId, installation and cloud ID) may be
 * stored where the system records who acted (`principal_ref`, `evaluated_principal`,
 * `on_behalf_of`, idempotency `principal_key`, a job's `__pos` principal fields), never in
 * telemetry; and the idempotency record's `response_body`, the stored replay of a success, is not
 * read: a handler result may echo a `zSafeText` field (`canaryNote` returns its title), results
 * are never logged, and the replay body is CONFIDENTIAL storage the replay needs (S02 design
 * §3.1, §3.10). After the runs, every sink is swept once more for any canary of any run.
 */

const COMMAND_RUNS = 300;
const QUERY_RUNS = 120;
const JOB_RUNS = 100;

const h = new CanaryHarness();
/** Every canary every run planted, for the final sweep. */
const ledger = new Canaries();
/** Generated runs completed, by property. */
const completed = { commands: 0, queries: 0, jobs: 0 };
/** `<stage>:<code>` of each command refusal, `SUCCEEDED` and `REPLAYED`. */
const outcomes = new Set<string>();
const queryOutcomes = new Set<string>();

beforeAll(() => h.start(), 180_000);
afterAll(() => h.stop());

/** Where each sink stood before a run, so the run's checks read only what it added. */
type Marks = { lines: number; hooks: number; spans: number; runner: number };

function marks(): Marks {
  return {
    lines: h.lines.length,
    hooks: h.hookArgs.length,
    spans: h.exporter.getFinishedSpans().length,
    runner: h.runnerLogs.length,
  };
}

const ALLOWED_LOG_FIELDS = new Set<string>([...BASE_LOG_FIELDS, ...Object.keys(KERNEL_LOG_FIELDS)]);

/** S02-AC-039: lines carry allow-listed fields only, and principals only as `principalHash`. */
function checkLogShape(lines: readonly string[]): void {
  for (const line of lines) {
    const fields = Object.keys(JSON.parse(line) as Record<string, unknown>);
    const extra = fields.filter((field) => !ALLOWED_LOG_FIELDS.has(field));
    expect(extra, `fields outside the allow-list in ${line}`).toEqual([]);
  }
}

/** The run's sinks: what it added to telemetry, and the rows of its correlations. */
async function assertRunClean(
  canaries: Canaries,
  from: Marks,
  correlationIds: readonly string[],
): Promise<void> {
  ledger.absorb(canaries);
  const lines = h.lines.slice(from.lines);
  checkLogShape(lines);
  assertNoCanary(
    canaries,
    {
      logs: lines,
      hooks: h.hookArgs.slice(from.hooks),
      spans: await h.spans(from.spans),
      runnerLogs: h.runnerLogs.slice(from.runner),
      metrics: h.metricSeries(),
      ...(await h.tableSinks(correlationIds)),
    },
    exemptIdentity,
  );
}

/**
 * Checks `property` over exactly `numRuns` runs: no time limit cuts the count short (S02-AC-019
 * asks for ≥ 500 runs in all). `examples` run first and count among them, so every scenario runs
 * at least once whatever the seed. `POS_PROPERTY_SEED` / `POS_PROPERTY_PATH` replay a reported
 * failure.
 */
async function checkAll<Ts>(
  property: fc.IAsyncProperty<Ts>,
  numRuns: number,
  examples: Ts[],
): Promise<void> {
  const seed = process.env['POS_PROPERTY_SEED'];
  const path = process.env['POS_PROPERTY_PATH'];
  const details = await fc.check(property, {
    numRuns,
    examples,
    endOnFailure: true,
    ...(seed === undefined ? {} : { seed: Number(seed) }),
    ...(path === undefined ? {} : { path }),
  });
  if (details.failed) {
    const report = await fc.asyncDefaultReportMessage(details);
    throw new Error(report, { cause: details.errorInstance });
  }
  expect(details.numRuns).toBe(numRuns);
}

let keys = 0;
const envelope = (command: string, payload: unknown, extra: Record<string, unknown> = {}) => {
  keys += 1;
  return {
    command,
    schemaVersion: '1',
    commandId: ids.next('cor').slice(4),
    idempotencyKey: `canary-key-${String(keys).padStart(6, '0')}`,
    payload,
    ...extra,
  } as CommandEnvelope;
};

/** The HTTP path: the outcome the caller would get, rejections included. */
/** Commands sent per tenant, for the `tenant.usage` check. */
const sent = new Map<TenantId, number>();

async function send(routeName: string, body: unknown, ctx: TrustedContext) {
  sent.set(ctx.tenantId, (sent.get(ctx.tenantId) ?? 0) + 1);
  try {
    const response = await h.bus.execute({ routeName, body, ctx });
    return { ok: true, ...response } as CommandOutcome;
  } catch (error) {
    if (!(error instanceof StageRejection)) throw error;
    return { ok: false, rejection: error } as CommandOutcome;
  }
}

const outcomeKey = (outcome: CommandOutcome): string => {
  if (!outcome.ok) return `${outcome.rejection.stage}:${outcome.rejection.code}`;
  return outcome.replayed ? 'REPLAYED' : 'SUCCEEDED';
};

/** A refusal's stage, code and field errors, for assertion messages. */
const detail = (error: unknown): string =>
  error instanceof StageRejection
    ? `${error.stage}:${error.code} ${JSON.stringify(error.fieldErrors)} ${String(error.cause)}`
    : String(error);

// --- generators --------------------------------------------------------------------------------

const label = fc.constantFrom('site', 'line', 'shift', 'area');
/** A valid `canaryNote` payload shape; every string becomes a canary carrier. */
const noteTemplate = fc.record(
  {
    title: fc.constant('t'),
    body: fc.record({
      text: fc.constant('x'),
      tags: fc.array(fc.constant('t'), { maxLength: 4 }),
    }),
    labels: fc.dictionary(label, fc.constant('v'), { maxKeys: 3 }),
    priority: fc.constantFrom('LOW', 'HIGH'),
    authorization: fc.constant('Bearer t'),
    forwarded: fc.record({ user: fc.constant('u'), system: fc.constant('s') }),
  },
  { requiredKeys: ['title', 'body'] },
);
const style = fc.constantFrom(...CANARY_TEXT_STYLES);
const styleAt = (index: number): CanaryTextStyle =>
  CANARY_TEXT_STYLES[index % CANARY_TEXT_STYLES.length] ?? 'exact';

/** A note template with every field, for the examples each property starts with. */
const FULL_NOTE: Record<string, unknown> = {
  title: 't',
  body: { text: 'x', tags: ['t', 't'] },
  labels: { site: 'v', line: 'v' },
  priority: 'HIGH',
  authorization: 'Bearer t',
  forwarded: { user: 'u', system: 's' },
};

/** `template` with a canary in every string but the `priority` enum. */
function plantNote(
  canaries: Canaries,
  template: Record<string, unknown>,
  textStyle: CanaryTextStyle,
): NotePayload {
  const { priority, ...texts } = template;
  const planted = plantCanaries(canaries, texts, 'payload', { style: textStyle, maxLength: 200 });
  return { ...(planted as object), ...(priority === undefined ? {} : { priority }) } as NotePayload;
}
const agentOrUser = fc.constantFrom('USER', 'AGENT_ON_BEHALF_OF_USER');

const COMMAND_SCENARIOS = [
  'success',
  'replay',
  'S3.envelopeKey',
  'S3.schemaVersion',
  'S3.unknownCommand',
  'S4.tooLong',
  'S4.unknownKeys',
  'S4.labelKey',
  'S4.type',
  'S5.principal',
  'S6.flag',
  'S7.connect',
  'S8.missing',
  'S9.deny',
  'S9.authzError',
  'S9.concealed',
  'S10.reuse',
  'S11.stale',
  'S12.domainRejection',
  'S12.throw',
  'S12.throwValue',
  'S12.pgError',
  'S12.uniqueViolation',
  'S12.badEvent',
  'S12.badJob',
  'S13.badResult',
  'S14.contention',
] as const;
type CommandScenario = (typeof COMMAND_SCENARIOS)[number];

/** The handler behaviour each S12–S14 scenario scripts; every other scenario runs `ok`. */
const BEHAVIOUR_OF: Partial<Record<CommandScenario, CommandBehaviour>> = {
  'S12.domainRejection': 'domainRejection',
  'S12.throw': 'throw',
  'S12.throwValue': 'throwValue',
  'S12.pgError': 'pgError',
  'S12.uniqueViolation': 'uniqueViolation',
  'S12.badEvent': 'badEvent',
  'S12.badJob': 'badJob',
  'S13.badResult': 'badResult',
  'S14.contention': 'contention',
};

/** The stage each scenario must end at; `SUCCEEDED`/`REPLAYED` for the successes. */
const EXPECTED: Record<CommandScenario, string> = {
  success: 'SUCCEEDED',
  replay: 'REPLAYED',
  'S3.envelopeKey': 'S3',
  'S3.schemaVersion': 'S3',
  'S3.unknownCommand': 'S3',
  'S4.tooLong': 'S4',
  'S4.unknownKeys': 'S4',
  'S4.labelKey': 'S4',
  'S4.type': 'S4',
  'S5.principal': 'S5',
  'S6.flag': 'S6',
  'S7.connect': 'S7',
  'S8.missing': 'S8',
  'S9.deny': 'S9',
  'S9.authzError': 'S9',
  'S9.concealed': 'S9',
  'S10.reuse': 'S10',
  'S11.stale': 'S11',
  'S12.domainRejection': 'S12',
  'S12.throw': 'S12',
  'S12.throwValue': 'S12',
  'S12.pgError': 'S12',
  'S12.uniqueViolation': 'S12',
  'S12.badEvent': 'S12',
  'S12.badJob': 'S12',
  'S13.badResult': 'S13',
  'S14.contention': 'S14',
};

type CommandRun = {
  readonly scenario: CommandScenario;
  readonly template: Record<string, unknown>;
  readonly style: CanaryTextStyle;
  readonly principal: 'USER' | 'AGENT_ON_BEHALF_OF_USER';
};

/** Runs one scenario; resolves with the last outcome and every correlation it used. */
async function runCommand(
  run: CommandRun,
  canaries: Canaries,
): Promise<{ outcome: CommandOutcome; correlationIds: string[] }> {
  const tenantId: TenantId = ids.next('tnt');
  const correlationIds: string[] = [];
  // One caller per run: idempotency records are scoped to the principal that sent the key.
  const base = callerContext(canaries, tenantId);
  const principal: TrustedContext['principal'] =
    run.principal === 'USER'
      ? base.principal
      : {
          type: 'AGENT_ON_BEHALF_OF_USER',
          accountId: canaries.next('identity', 'principal.accountId'),
          agent: 'ROVO',
          toolKey: 'canary-tool',
        };
  const context = (overrides: Partial<TrustedContext> = {}) => {
    const ctx: TrustedContext = {
      ...base,
      correlationId: ids.next('cor'),
      principal,
      surface: principal.type === 'USER' ? 'UI_GLOBAL_PAGE' : 'ROVO_ACTION',
      ...overrides,
    };
    correlationIds.push(ctx.correlationId);
    return ctx;
  };
  const text = (where: string) => canaryText(canaries.next('payload', where), run.style);
  const payload = plantNote(canaries, run.template, run.style);
  const note = (body: unknown, ctx = context()) => send('canaryNote', body, ctx);
  h.script.command = BEHAVIOUR_OF[run.scenario] ?? 'ok';

  switch (run.scenario) {
    case 'success':
      return { outcome: await note(envelope('canaryNote', payload)), correlationIds };
    case 'replay': {
      const first = envelope('canaryNote', payload);
      await note(first);
      return { outcome: await note(first), correlationIds };
    }
    case 'S3.envelopeKey': {
      const key = canaries.next('key', 'envelope.<key>');
      const body = { ...envelope('canaryNote', payload), [key]: text(`envelope.${key}`) };
      return { outcome: await note(body), correlationIds };
    }
    case 'S3.schemaVersion': {
      const body = envelope('canaryNote', payload, { schemaVersion: text('schemaVersion') });
      return { outcome: await note(body), correlationIds };
    }
    case 'S3.unknownCommand': {
      const route = canaries.next('payload', 'route');
      return { outcome: await send(route, envelope(route, payload), context()), correlationIds };
    }
    case 'S4.tooLong': {
      const title = text('payload.title').padEnd(241, ` ${canaries.next('payload', 'title')}`);
      return { outcome: await note(envelope('canaryNote', { ...payload, title })), correlationIds };
    }
    case 'S4.unknownKeys': {
      const planted = plantCanaries(canaries, run.template, 'payload', {
        style: run.style,
        maxLength: 200,
        extraKeys: true,
      });
      return { outcome: await note(envelope('canaryNote', planted)), correlationIds };
    }
    case 'S4.labelKey': {
      const key = canaries.next('key', 'payload.labels.<key>');
      const labels = { ...payload.labels, [key]: text('payload.labels').repeat(9) };
      return {
        outcome: await note(envelope('canaryNote', { ...payload, labels })),
        correlationIds,
      };
    }
    case 'S4.type': {
      const body = { ...payload.body, tags: text('payload.body.tags') };
      return {
        outcome: await note(envelope('canaryNote', { ...payload, body })),
        correlationIds,
      };
    }
    case 'S5.principal': {
      const ctx = context({
        principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' },
        surface: 'PRODUCT_TRIGGER',
      });
      return { outcome: await note(envelope('canaryNote', payload), ctx), correlationIds };
    }
    case 'S6.flag':
      h.flags.set(NOTE_FLAG, false, tenantId);
      return { outcome: await note(envelope('canaryNote', payload)), correlationIds };
    case 'S7.connect':
      h.failNextTx = Object.assign(new Error(`connect ECONNREFUSED ${text('error')}`), {
        code: 'ECONNREFUSED',
      });
      return { outcome: await note(envelope('canaryNote', payload)), correlationIds };
    case 'S8.missing':
    case 'S11.stale':
    case 'S9.concealed': {
      const missing = run.scenario === 'S8.missing';
      const id: PrefixedId<'prc'> = missing
        ? ids.next('prc')
        : await seedProcedure(h.tdb, tenantId, 3);
      const body = envelope(
        'canaryEdit',
        {
          procedureId: id,
          title: payload.title,
          // JSON has no `undefined`; the request hash refuses one.
          ...(payload.labels === undefined ? {} : { labels: payload.labels }),
        },
        { expected: [{ aggregate: 'procedure', id, revision: missing ? 1 : 2 }] },
      );
      if (run.scenario === 'S9.concealed') {
        h.authz.deny('procedure.author').deny('procedure.read');
      }
      try {
        const ctx = context({ principal: base.principal, surface: 'UI_GLOBAL_PAGE' });
        return { outcome: await send('canaryEdit', body, ctx), correlationIds };
      } finally {
        h.authz.allow('procedure.author').allow('procedure.read');
      }
    }
    case 'S9.deny':
    case 'S9.authzError':
      if (run.scenario === 'S9.deny') h.authz.deny('procedure.author', { reasons: ['NO_GRANT'] });
      else h.authz.fail(new Error(`policy store down: ${text('error')}`));
      try {
        return { outcome: await note(envelope('canaryNote', payload)), correlationIds };
      } finally {
        h.authz.allow('procedure.author').fail(null);
      }
    case 'S10.reuse': {
      const first = envelope('canaryNote', payload);
      await note(first);
      const reused = {
        ...first,
        commandId: ids.next('cor').slice(4),
        payload: { ...payload, title: text('payload.title') },
      };
      return { outcome: await note(reused), correlationIds };
    }
    case 'S12.domainRejection':
    case 'S12.throw':
    case 'S12.throwValue':
    case 'S12.pgError':
    case 'S12.uniqueViolation':
    case 'S12.badEvent':
    case 'S12.badJob':
    case 'S13.badResult':
    case 'S14.contention': {
      const labels = { [canaries.next('key', 'payload.labels.<key>')]: text('payload.labels') };
      const body = envelope('canaryNote', { ...payload, labels });
      return { outcome: await note(body), correlationIds };
    }
  }
}

describe('commands: every stage S3–S14, success and replay (S02-AC-019, S02-AC-039)', () => {
  it(`leaves no canary in any sink across ${String(COMMAND_RUNS)} generated runs`, async () => {
    const property = fc.asyncProperty(
      fc.constantFrom(...COMMAND_SCENARIOS),
      noteTemplate,
      style,
      agentOrUser,
      async (scenario, template, textStyle, principal) => {
        const canaries = new Canaries();
        const from = marks();
        h.authz.calls.length = 0;
        const { outcome, correlationIds } = await runCommand(
          { scenario, template, style: textStyle, principal },
          canaries,
        );
        const key = outcomeKey(outcome);
        const why = outcome.ok ? key : detail(outcome.rejection);
        expect(key.split(':')[0], `${scenario} ended at ${why}`).toBe(EXPECTED[scenario]);
        outcomes.add(key);
        await assertRunClean(canaries, from, correlationIds);
        completed.commands += 1;
      },
    );
    await checkAll(
      property,
      COMMAND_RUNS,
      COMMAND_SCENARIOS.map((scenario, index) => [
        scenario,
        FULL_NOTE,
        styleAt(index),
        index % 2 === 0 ? 'USER' : 'AGENT_ON_BEHALF_OF_USER',
      ]),
    );
    // Every stage the property can reach was reached, success and replay too.
    const stages = new Set([...outcomes].map((key) => key.split(':')[0]));
    expect([...stages].sort()).toEqual([...new Set(Object.values(EXPECTED))].sort());
  }, 900_000);

  it('reports each tenant once on its tenant.usage line: commands and audit rows (S02-DR-126)', async () => {
    const from = h.lines.length;
    h.usage.flush();
    const raw = h.lines.slice(from);
    checkLogShape(raw);
    const lines = raw
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line['msg'] === 'tenant.usage');
    const byTenant = new Map(lines.map((line) => [line['tenantId'], line]));
    expect(byTenant.size).toBe(lines.length);
    expect([...byTenant.keys()].sort()).toEqual([...sent.keys()].sort());
    for (const [tenantId, commands] of sent) {
      // Only command runs so far: every audit row of the tenant is one the bus wrote.
      const [audit] = await h.tdb.postgres.sql<{ rows: number }>(
        'SELECT count(*)::int AS rows FROM kernel.audit_events WHERE tenant_id = $1',
        [tenantId],
      );
      expect(byTenant.get(tenantId)).toMatchObject({
        commands,
        queries: 0,
        auditRows: audit?.rows,
        outboxEvents: 0,
        bytesIn: 0,
      });
    }
  });
});

// --- queries -----------------------------------------------------------------------------------

const QUERY_SCENARIOS = [
  'list',
  'listPaged',
  'get',
  'S3.envelopeKey',
  'S3.page',
  'S4.unknownKeys',
  'S4.tooLong',
  'S4.labelKey',
  'S4.cursor',
  'S5.principal',
  'S6.flag',
  'S8.missing',
  'S9.deny',
  'handler.throw',
  'handler.pgError',
] as const;
type QueryScenario = (typeof QUERY_SCENARIOS)[number];

const QUERY_BEHAVIOUR: Partial<Record<QueryScenario, QueryBehaviour>> = {
  'handler.throw': 'throw',
  'handler.pgError': 'pgError',
};

/** The last query refusal, for assertion messages. */
let lastRefusal = '';

const queryEnvelope = (query: string, params: unknown, extra: object = {}) =>
  ({ query, schemaVersion: '1', params, ...extra }) as QueryEnvelope;

/** Runs one query scenario; resolves with `SUCCEEDED` or `<code>`. */
async function runQuery(
  scenario: QueryScenario,
  textStyle: CanaryTextStyle,
  canaries: Canaries,
): Promise<{ outcome: string; correlationIds: string[] }> {
  lastRefusal = '';
  const tenantId: TenantId = ids.next('tnt');
  const correlationIds: string[] = [];
  const text = (where: string) => canaryText(canaries.next('payload', where), textStyle);
  // Two notes whose titles are canaries: results carry them, nothing else may.
  for (const where of ['note.1', 'note.2']) {
    const id = await seedProcedure(h.tdb, tenantId);
    await h.tdb.postgres.sql('UPDATE public.it_bus_procedures SET title = $2 WHERE id = $1', [
      id,
      text(where),
    ]);
  }
  // One caller per run: a cursor is bound to the principal that received it.
  const caller = callerContext(canaries, tenantId);
  const ask = async (routeName: string, body: unknown, overrides: Partial<TrustedContext> = {}) => {
    const ctx = { ...caller, correlationId: ids.next('cor'), ...overrides };
    correlationIds.push(ctx.correlationId);
    try {
      return await h.queries.execute({ routeName, body, ctx });
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      lastRefusal = detail(error);
      return error.code;
    }
  };
  const list = (params: unknown, extra: object = {}, overrides: Partial<TrustedContext> = {}) =>
    ask('canaryNotes', queryEnvelope('canaryNotes', params, extra), overrides);
  const search = { search: text('params.search') };
  h.script.query = QUERY_BEHAVIOUR[scenario] ?? 'ok';
  const settle = (result: unknown) => ({
    outcome: typeof result === 'string' ? result : 'SUCCEEDED',
    correlationIds,
  });

  switch (scenario) {
    case 'list':
    case 'handler.throw':
    case 'handler.pgError':
      return settle(await list(search));
    case 'listPaged': {
      const first = await list(search, { page: { limit: 1 } });
      const cursor =
        typeof first === 'string' ? undefined : (first.result as { nextCursor?: string });
      return settle(await list(search, { page: { limit: 1, cursor: cursor?.nextCursor } }));
    }
    case 'get': {
      const [row] = await h.tdb.postgres.sql<{ id: string }>(
        'SELECT id FROM public.it_bus_procedures WHERE tenant_id = $1 LIMIT 1',
        [tenantId],
      );
      const params = { procedureId: row?.id };
      return settle(await ask('canaryNoteById', queryEnvelope('canaryNoteById', params)));
    }
    case 'S3.envelopeKey': {
      const key = canaries.next('key', 'envelope.<key>');
      return settle(await list(search, { [key]: text(`envelope.${key}`) }));
    }
    case 'S3.page':
      return settle(
        await ask(
          'canaryNoteById',
          queryEnvelope('canaryNoteById', { procedureId: 'x' }, { page: { cursor: text('c') } }),
        ),
      );
    case 'S4.unknownKeys': {
      const params = plantCanaries(canaries, search, 'params', { extraKeys: true });
      return settle(await list(params));
    }
    case 'S4.tooLong':
      return settle(await list({ search: text('params.search').repeat(9) }));
    case 'S4.labelKey': {
      const key = canaries.next('key', 'params.labels.<key>');
      return settle(await list({ ...search, labels: { [key]: text('labels').repeat(9) } }));
    }
    case 'S4.cursor':
      return settle(await list(search, { page: { cursor: text('page.cursor') } }));
    case 'S5.principal':
      return settle(
        await list(
          search,
          {},
          { principal: { type: 'APP', reason: 'PRODUCT_TRIGGER' }, surface: 'PRODUCT_TRIGGER' },
        ),
      );
    case 'S6.flag':
      h.flags.set(NOTE_FLAG, false, tenantId);
      return settle(await list(search));
    case 'S8.missing':
      return settle(
        await ask(
          'canaryNoteById',
          queryEnvelope('canaryNoteById', { procedureId: canaries.next('payload', 'id') }),
        ),
      );
    case 'S9.deny':
      h.authz.deny('procedure.read');
      try {
        return settle(await list(search));
      } finally {
        h.authz.allow('procedure.read');
      }
  }
}

const QUERY_EXPECTED: Record<QueryScenario, string> = {
  list: 'SUCCEEDED',
  listPaged: 'SUCCEEDED',
  get: 'SUCCEEDED',
  'S3.envelopeKey': 'VALIDATION_FAILED',
  'S3.page': 'VALIDATION_FAILED',
  'S4.unknownKeys': 'VALIDATION_FAILED',
  'S4.tooLong': 'VALIDATION_FAILED',
  'S4.labelKey': 'VALIDATION_FAILED',
  'S4.cursor': 'VALIDATION_FAILED',
  'S5.principal': 'FORBIDDEN',
  'S6.flag': 'PRECONDITION_FAILED',
  'S8.missing': 'NOT_FOUND',
  'S9.deny': 'FORBIDDEN',
  'handler.throw': 'INTERNAL_ERROR',
  'handler.pgError': 'INTERNAL_ERROR',
};

describe('queries: refusals at S3–S9, failing handlers and served pages (S02-AC-039)', () => {
  it(`leaves no canary in any sink across ${String(QUERY_RUNS)} generated runs`, async () => {
    const property = fc.asyncProperty(
      fc.constantFrom(...QUERY_SCENARIOS),
      style,
      async (scenario, textStyle) => {
        const canaries = new Canaries();
        const from = marks();
        const { outcome, correlationIds } = await runQuery(scenario, textStyle, canaries);
        expect(`${scenario}:${outcome} ${lastRefusal}`).toBe(
          `${scenario}:${QUERY_EXPECTED[scenario]} ${lastRefusal}`,
        );
        queryOutcomes.add(`${scenario}:${outcome}`);
        await assertRunClean(canaries, from, correlationIds);
        completed.queries += 1;
      },
    );
    await checkAll(
      property,
      QUERY_RUNS,
      QUERY_SCENARIOS.map((scenario, index) => [scenario, styleAt(index)]),
    );
    expect(queryOutcomes.size).toBe(QUERY_SCENARIOS.length);
  }, 600_000);
});

// --- jobs and deliveries -----------------------------------------------------------------------

/** What the board consumer's dispatch of `canaryTouch` returned, by delivery behaviour. */
const DISPATCHED: Record<DeliveryBehaviour, string | undefined> = {
  dispatch: 'OK',
  dispatchRejected: 'S4:VALIDATION_FAILED',
  throw: undefined,
  pgError: undefined,
};

/** Final outcomes of the job a note scheduled and of the delivery of the event it emitted. */
const JOB_FINAL = new Set(['SUCCEEDED', 'DEAD_LETTERED']);

describe('jobs and event deliveries: success, retries, dead letters and dispatch (S02-AC-039)', () => {
  it(`leaves no canary in any sink across ${String(JOB_RUNS)} generated runs`, async () => {
    // Deliver what the command runs left behind first, so each run waits for its own work only.
    await h.drain(180_000);
    const property = fc.asyncProperty(
      noteTemplate,
      style,
      fc.constantFrom(...JOB_BEHAVIOURS),
      fc.constantFrom(...DELIVERY_BEHAVIOURS),
      async (template, textStyle, job: JobBehaviour, delivery: DeliveryBehaviour) => {
        const canaries = new Canaries();
        const from = marks();
        const tenantId: TenantId = ids.next('tnt');
        const payload = plantNote(canaries, template, textStyle);
        h.script.command = 'ok';
        h.script.jobs.set(payload.title, job);
        h.script.deliveries.set(payload.title, delivery);
        const ctx = callerContext(canaries, tenantId);
        const outcome = await send('canaryNote', envelope('canaryNote', payload), ctx);
        const why = outcome.ok ? 'ok' : detail(outcome.rejection);
        expect(outcomeKey(outcome), `the note: ${why}`).toBe('SUCCEEDED');
        await h.publishAll();

        const correlationId = ctx.correlationId;
        const attempts = (task: string) =>
          h.settled.attempts.filter((a) => a.task === task && a.correlationId === correlationId);
        const fileOutcome = await h.until(
          () => attempts(FILE_TASK).find((a) => JOB_FINAL.has(a.outcome))?.outcome,
          20_000,
          `the ${job} job of ${correlationId}`,
        );
        const deliveryAttempt = await h.until(
          () => attempts('pos.event.deliver').find((a) => JOB_FINAL.has(a.outcome))?.outcome,
          20_000,
          `the ${delivery} delivery of ${correlationId}`,
        );
        const delivered = h.settled.deliveries.find(
          (d) => d.correlationId === correlationId && d.consumerKey === BOARD_CONSUMER,
        );
        expect(fileOutcome).toBe(job === 'ok' || job === 'retry' ? 'SUCCEEDED' : 'DEAD_LETTERED');
        expect(delivered?.result).toBe(
          delivery === 'throw' || delivery === 'pgError' ? 'FAILED' : 'PROCESSED',
        );
        expect(deliveryAttempt).toBe(
          delivered?.result === 'FAILED' ? 'DEAD_LETTERED' : 'SUCCEEDED',
        );
        expect(h.script.dispatched.get(payload.title)).toBe(DISPATCHED[delivery]);
        await assertRunClean(canaries, from, [correlationId]);
        completed.jobs += 1;
      },
    );
    // Every job behaviour against every delivery behaviour once, then generated runs.
    await checkAll(
      property,
      JOB_RUNS,
      JOB_BEHAVIOURS.flatMap((job, j) =>
        DELIVERY_BEHAVIOURS.map(
          (
            delivery,
            d,
          ): [Record<string, unknown>, CanaryTextStyle, JobBehaviour, DeliveryBehaviour] => [
            FULL_NOTE,
            styleAt(j + d),
            job,
            delivery,
          ],
        ),
      ),
    );
  }, 900_000);
});

describe('every sink after every run', () => {
  it('holds no canary of any run, and the suite made at least 500 runs', async () => {
    await h.drain(60_000);
    expect(completed.commands + completed.queries + completed.jobs).toBeGreaterThanOrEqual(500);
    assertNoCanary(
      ledger,
      {
        logs: h.lines,
        hooks: h.hookArgs,
        spans: await h.spans(),
        runnerLogs: h.runnerLogs,
        metrics: h.metricSeries(),
        ...(await h.tableSinks()),
      },
      exemptIdentity,
    );
    expect(ledger.size).toBeGreaterThan(5_000);
  }, 180_000);

  it('finds a canary only in the exempt replay body, where a result echoes the title', async () => {
    // The edge case the exemption is for: `canaryNote` returns its `zSafeText` title, so the
    // stored replay of a success holds a payload canary. The result is never logged (the sweep
    // above read every log line and hook argument); the replay body is CONFIDENTIAL storage the
    // replay must return as it was (S02 design §3.1, §3.10), so the suite allows it there only.
    const replays = await h.tdb.postgres.sql<{ body: unknown }>(
      `SELECT response_body AS body FROM kernel.idempotency_records
        WHERE command = 'canaryNote' AND response_body IS NOT NULL`,
    );
    const echoes = findCanaries(ledger, { replays: replays.map((row) => row.body) });
    expect(echoes.length).toBeGreaterThan(0);
    // Only the echoed title: no other payload field, key, header, token or identity.
    expect(
      new Set(echoes.map(({ canary }) => `${String(canary?.kind)} ${String(canary?.where)}`)),
    ).toEqual(new Set(['payload payload.title']));
  });
});
