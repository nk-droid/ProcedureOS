import type {
  CommandEnvelope,
  FeatureFlagView,
  FlagValue,
  Page,
  PrefixedId,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import { Secret } from '../../src/config/secret.js';
import { AggregateLockRegistry } from '../../src/db/aggregate-locks.js';
import { CachedFlagReader } from '../../src/flags/cache.js';
import { FlagRegistry, defineFlag } from '../../src/flags/define-flag.js';
import { listFeatureFlagsQuery } from '../../src/flags/list-feature-flags.js';
import { FlagChangeListener } from '../../src/flags/listener.js';
import { FLAG_SET_AUDIT_ACTION, setFeatureFlagCommand } from '../../src/flags/set-feature-flag.js';
import { featureFlagLock } from '../../src/flags/store.js';
import type { CommandOutcome } from '../../src/pipeline/command-bus.js';
import { defineCommand } from '../../src/pipeline/define-command.js';
import { CommandRegistry } from '../../src/pipeline/registry.js';
import type { StageRejection } from '../../src/pipeline/rejection.js';
import { CursorCodec } from '../../src/query/cursor.js';
import type { CursorKey } from '../../src/query/cursor.js';
import { QueryBus } from '../../src/query/query-bus.js';
import { QueryRegistry } from '../../src/query/registry.js';
import { FakeAuthorizationService } from '../../src/testing/authorization.js';
import { FixedClock } from '../../src/testing/clock.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';
import { NOW, auditRows, commandBus, envelope, ids, userContext } from './fixtures/command-bus.js';
import type { BusHarness } from './fixtures/command-bus.js';

/**
 * T02-021: `setFeatureFlag` and `listFeatureFlags` through the real buses and flag cache on the
 * migrated schema, and a command gated by a flag (S02-AC-045): `featureDisabled`, stale revisions,
 * `UNKNOWN_FLAG`, the `ADMIN` audit row; `null` deletes the override (S02-DR-111).
 */
let tdb: TestDatabase;
const tenantA = ids.next('tnt');
const tenantB = ids.next('tnt');
const GATE = 'pos.x.enabled';
const LAYOUT = 'pos.runtime.stepLayout';
const REASON = 'Pilot on line 4 this week';
const ON: FlagValue = { type: 'boolean', enabled: true };
const OFF: FlagValue = { type: 'boolean', enabled: false };

const flags = new FlagRegistry()
  .register(
    defineFlag({
      key: GATE,
      type: 'boolean',
      default: false,
      owner: 'S02',
      description: 'Gates runProbe',
    }),
  )
  .register(
    defineFlag({
      key: LAYOUT,
      type: 'variant',
      variants: ['compact', 'two-column'],
      default: 'compact',
      owner: 'S10',
      description: 'Layout of the step screen',
    }),
  )
  .seal();

/** A command gated by `pos.x.enabled` (S02-DR-016). */
const runProbe = defineCommand({
  name: 'runProbe',
  payload: z.strictObject({}),
  result: z.strictObject({ ran: z.boolean() }),
  permission: 'procedure.author',
  flag: GATE,
  handler: () => Promise.resolve({ result: { ran: true }, revisions: {} }),
});

let reader: CachedFlagReader;
let authz: FakeAuthorizationService;
let harness: BusHarness;
let queries: QueryBus;

function compose(): void {
  const clock = new FixedClock(NOW);
  const payloads = new AuditPayloadRegistry();
  const audit = new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true });
  const registry = new CommandRegistry()
    .register(setFeatureFlagCommand({ flags, payloads }))
    .register(runProbe)
    .seal();
  const locks = new AggregateLockRegistry();
  locks.register(featureFlagLock);
  reader = new CachedFlagReader({ flags, db: tdb.db, clock });
  authz = new FakeAuthorizationService().allow('tenant.settings.manage').allow('procedure.author');
  harness = commandBus(tdb, registry, () => ({ flags: reader, locks, authz, audit, clock }));
  const keys: readonly CursorKey[] = [{ kid: 'k1', key: new Uint8Array(32).fill(3) }];
  queries = new QueryBus({
    registry: new QueryRegistry().register(listFeatureFlagsQuery(flags)).seal(),
    db: tdb.db,
    flags: reader,
    authz,
    cursors: new CursorCodec(new Secret(keys), clock),
    audit,
    clock,
  });
}

const setFlag = (
  key: string,
  value: FlagValue | null,
  expected?: CommandEnvelope['expected'],
): CommandEnvelope =>
  envelope(
    'setFeatureFlag',
    { key, value, reason: REASON },
    expected === undefined ? {} : { expected },
  );

const probe = () => envelope('runProbe', {});

const dispatch = (ctx: TrustedContext, body: CommandEnvelope) => harness.bus.dispatch(ctx, body);

type SetResult = { flagId: PrefixedId<'ffl'> | null; revision: number };

function succeeded(outcome: CommandOutcome): { result: SetResult; revisions: unknown } {
  if (!outcome.ok) {
    throw new Error(`rejected at ${outcome.rejection.stage}: ${outcome.rejection.code}`);
  }
  return outcome.body as unknown as { result: SetResult; revisions: unknown };
}

function rejected(outcome: CommandOutcome): StageRejection {
  if (outcome.ok) throw new Error('expected a rejection');
  return outcome.rejection;
}

const expectedFor = (
  flagId: PrefixedId<'ffl'> | null,
  revision: number,
): CommandEnvelope['expected'] =>
  flagId === null ? [] : [{ aggregate: 'feature_flag', id: flagId, revision }];

const fieldErrors = (rejection: StageRejection) =>
  rejection.fieldErrors.map((e) => [e.path, e.code]);

type OverrideRow = {
  id: string;
  key: string;
  value: unknown;
  revision: string;
  updated_by: string;
};

/** The tenant's overrides, as the superuser. */
const overrides = (tenantId: TenantId) =>
  tdb.postgres.sql<OverrideRow>(
    `SELECT id, key, value, revision::text AS revision, updated_by
       FROM kernel.feature_flags WHERE tenant_id = $1 ORDER BY key`,
    [tenantId],
  );

const seedGlobal = (key: string, value: FlagValue) =>
  tdb.postgres.sql(
    `INSERT INTO kernel.feature_flags (id, key, tenant_id, value, reason, updated_by)
     VALUES ($1, $2, NULL, $3, 'Seeded by the test', 'ops:test')`,
    [ids.next('ffl'), key, JSON.stringify(value)],
  );

async function list(
  ctx: TrustedContext,
  params: Record<string, unknown> = {},
  page: Record<string, unknown> = {},
): Promise<Page<FeatureFlagView>> {
  const response = await queries.execute({
    routeName: 'listFeatureFlags',
    body: { query: 'listFeatureFlags', schemaVersion: '1', params, page },
    ctx,
  });
  return response.result as Page<FeatureFlagView>;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.postgres.sql('DELETE FROM kernel.feature_flags');
  compose();
});

describe('a command behind a flag (S02-AC-045, S02-DR-016)', () => {
  it('is refused for a tenant whose override turns the flag off, though it is on globally', async () => {
    await seedGlobal(GATE, ON);
    succeeded(await dispatch(userContext(tenantA), setFlag(GATE, OFF)));

    const ctx = userContext(tenantA);
    const off = rejected(await dispatch(ctx, probe()));
    expect([off.stage, off.code, off.messageKey, off.remediation]).toEqual([
      'S6',
      'PRECONDITION_FAILED',
      'pos.error.featureDisabled',
      { kind: 'CONTACT_ROLE', messageKey: 'pos.remediation.contactRole', roleKey: 'tenant.admin' },
    ]);
    expect((await auditRows(tdb, ctx.correlationId)).map((r) => [r.kind, r.error_code])).toEqual([
      ['REJECTION', 'PRECONDITION_FAILED'],
    ]);

    expect(succeeded(await dispatch(userContext(tenantB), probe())).result).toEqual({ ran: true });
  });

  it('runs on every process once the change commits (NOTIFY pos_flags)', async () => {
    const listener = new FlagChangeListener({ db: tdb.db, cache: reader });
    await listener.start();
    try {
      expect(rejected(await dispatch(userContext(tenantA), probe())).code).toBe(
        'PRECONDITION_FAILED',
      );
      succeeded(await dispatch(userContext(tenantA), setFlag(GATE, ON)));
      // The clock stands still, so only the notification can evict the cached `false`.
      await expect.poll(async () => (await dispatch(userContext(tenantA), probe())).ok).toBe(true);
    } finally {
      await listener.close();
    }
  });
});

describe('setFeatureFlag (S02-DR-111)', () => {
  it('creates an override, audited as COMMAND and as ADMIN kernel.flag.set', async () => {
    const ctx = userContext(tenantA);
    const body = succeeded(await dispatch(ctx, setFlag(GATE, ON)));
    const { flagId } = body.result;
    expect(body.result).toEqual({ flagId: expect.stringMatching(/^ffl_/) as string, revision: 1 });
    expect(body.revisions).toEqual({ [`feature_flag:${String(flagId)}`]: 1 });
    expect(await overrides(tenantA)).toEqual([
      { id: flagId, key: GATE, value: ON, revision: '1', updated_by: 'user:account-0001' },
    ]);

    const rows = await auditRows(tdb, ctx.correlationId);
    expect(rows.map((r) => [r.kind, r.action, r.result])).toEqual([
      ['COMMAND', 'setFeatureFlag', 'SUCCEEDED'],
      ['ADMIN', FLAG_SET_AUDIT_ACTION, 'SUCCEEDED'],
    ]);
    expect(rows[0]).toMatchObject({ evaluated_principal: 'user:account-0001' });
    expect(rows[1]).toMatchObject({
      aggregate_type: 'feature_flag',
      aggregate_id: flagId,
      aggregate_revision: '1',
      payload: { key: GATE, before: null, after: ON, reason: REASON },
      payload_schema: 'kernel.flag.set@1',
    });
  });

  it('updates the override at its revision and refuses a caller with a stale view', async () => {
    const compact: FlagValue = { type: 'variant', variant: 'compact' };
    const twoColumn: FlagValue = { type: 'variant', variant: 'two-column' };
    const { flagId } = succeeded(
      await dispatch(userContext(tenantA), setFlag(LAYOUT, twoColumn)),
    ).result;

    // An override exists: a caller that does not name it has not seen it.
    const unnamed = rejected(await dispatch(userContext(tenantA), setFlag(LAYOUT, compact)));
    expect([unnamed.stage, unnamed.code, unnamed.reason, unnamed.remediation?.kind]).toEqual([
      'S12',
      'CONFLICT_STALE_REVISION',
      'FLAG_OVERRIDE_NOT_EXPECTED',
      'REFRESH',
    ]);
    expect(fieldErrors(unnamed)).toEqual([['expected', 'STALE']]);

    const ctx = userContext(tenantA);
    const updated = succeeded(
      await dispatch(ctx, setFlag(LAYOUT, compact, expectedFor(flagId, 1))),
    );
    expect(updated.result).toEqual({ flagId, revision: 2 });
    expect((await auditRows(tdb, ctx.correlationId))[1]).toMatchObject({
      aggregate_revision: '2',
      payload: { key: LAYOUT, before: twoColumn, after: compact, reason: REASON },
    });

    const stale = rejected(
      await dispatch(userContext(tenantA), setFlag(LAYOUT, twoColumn, expectedFor(flagId, 1))),
    );
    expect([stale.stage, stale.code]).toEqual(['S11', 'CONFLICT_STALE_REVISION']);
    expect(fieldErrors(stale)).toEqual([['expected[0]', 'STALE']]);

    // Naming another key's override is just as stale.
    const gate = succeeded(await dispatch(userContext(tenantA), setFlag(GATE, ON))).result;
    const crossed = rejected(
      await dispatch(
        userContext(tenantA),
        setFlag(LAYOUT, twoColumn, expectedFor(gate.flagId, gate.revision)),
      ),
    );
    expect([crossed.stage, crossed.code]).toEqual(['S12', 'CONFLICT_STALE_REVISION']);

    // So is naming an override where there is none.
    await tdb.postgres.sql('DELETE FROM kernel.feature_flags WHERE id = $1', [flagId]);
    const ghost = rejected(
      await dispatch(userContext(tenantA), setFlag(LAYOUT, compact, expectedFor(gate.flagId, 1))),
    );
    expect([ghost.stage, ghost.code, ghost.reason]).toEqual([
      'S12',
      'CONFLICT_STALE_REVISION',
      'FLAG_OVERRIDE_ABSENT',
    ]);
    expect((await overrides(tenantA)).map((r) => [r.key, r.revision])).toEqual([[GATE, '1']]);
  });

  it('deletes the override with a null value; deleting none succeeds and changes nothing', async () => {
    const created = succeeded(await dispatch(userContext(tenantA), setFlag(GATE, ON))).result;
    const ctx = userContext(tenantA);
    const deleted = succeeded(
      await dispatch(ctx, setFlag(GATE, null, expectedFor(created.flagId, 1))),
    );
    expect([deleted.result, deleted.revisions]).toEqual([{ flagId: null, revision: 0 }, {}]);
    expect(await overrides(tenantA)).toEqual([]);
    expect((await auditRows(tdb, ctx.correlationId))[1]).toMatchObject({
      action: FLAG_SET_AUDIT_ACTION,
      aggregate_type: 'feature_flag',
      aggregate_id: created.flagId,
      aggregate_revision: null,
      payload: { key: GATE, before: ON, after: null, reason: REASON },
    });

    const again = userContext(tenantA);
    const none = succeeded(await dispatch(again, setFlag(GATE, null)));
    expect(none.result).toEqual({ flagId: null, revision: 0 });
    expect((await auditRows(tdb, again.correlationId))[1]).toMatchObject({
      aggregate_id: null,
      payload: { key: GATE, before: null, after: null },
    });
  });

  it('refuses a key that is not defined and a value that does not fit the flag', async () => {
    const ctx = userContext(tenantA);
    const unknown = rejected(await dispatch(ctx, setFlag('pos.not.defined', ON)));
    expect([unknown.stage, unknown.code, unknown.reason]).toEqual([
      'S12',
      'VALIDATION_FAILED',
      'UNKNOWN_FLAG',
    ]);
    expect(fieldErrors(unknown)).toEqual([['payload.key', 'UNKNOWN_FLAG']]);
    expect((await auditRows(tdb, ctx.correlationId)).map((r) => [r.kind, r.error_code])).toEqual([
      ['REJECTION', 'VALIDATION_FAILED'],
    ]);

    const wrongType = rejected(
      await dispatch(userContext(tenantA), setFlag(GATE, { type: 'variant', variant: 'compact' })),
    );
    expect(fieldErrors(wrongType)).toEqual([['payload.value.type', 'INVALID_ENUM']]);
    const wrongVariant = rejected(
      await dispatch(userContext(tenantA), setFlag(LAYOUT, { type: 'variant', variant: 'wide' })),
    );
    expect(fieldErrors(wrongVariant)).toEqual([['payload.value.variant', 'INVALID_ENUM']]);
    expect(await overrides(tenantA)).toEqual([]);
  });

  it('needs tenant.settings.manage on the tenant, and a user rather than an agent', async () => {
    authz.deny('tenant.settings.manage');
    const denied = rejected(await dispatch(userContext(tenantA), setFlag(GATE, ON)));
    expect([denied.stage, denied.code]).toEqual(['S9', 'FORBIDDEN']);
    expect(authz.calls.map((c) => [c.action, c.resource.kind])).toEqual([
      ['tenant.settings.manage', 'TENANT'],
    ]);

    const agent = userContext(tenantA, {
      principal: {
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: 'account-0001',
        agent: 'ROVO',
        toolKey: 'pos-flags',
      },
      surface: 'ROVO_ACTION',
    });
    expect(rejected(await dispatch(agent, setFlag(GATE, ON))).stage).toBe('S5');
    expect(await overrides(tenantA)).toEqual([]);
  });

  it('replays a repeated request; of two concurrent creates one wins, the other is stale', async () => {
    const body = setFlag(GATE, ON);
    const first = succeeded(await dispatch(userContext(tenantA), body));
    const again = await dispatch(userContext(tenantA), body);
    expect(again.ok && again.replayed).toBe(true);
    expect(succeeded(again).result).toEqual(first.result);

    const racing = await Promise.all([
      dispatch(userContext(tenantB), setFlag(GATE, ON)),
      dispatch(userContext(tenantB), setFlag(GATE, OFF)),
    ]);
    expect(racing.map((o) => (o.ok ? 'OK' : o.rejection.code)).sort()).toEqual([
      'CONFLICT_STALE_REVISION',
      'OK',
    ]);
    expect(await overrides(tenantB)).toHaveLength(1);
  });
});

describe('listFeatureFlags', () => {
  it('shows each flag with the value the tenant sees, its source and the override to name', async () => {
    await seedGlobal(LAYOUT, { type: 'variant', variant: 'two-column' });
    const set = succeeded(await dispatch(userContext(tenantA), setFlag(GATE, ON))).result;

    expect((await list(userContext(tenantA))).items).toEqual([
      {
        key: LAYOUT,
        type: 'variant',
        effective: { type: 'variant', variant: 'two-column' },
        source: 'GLOBAL',
        owner: 'S10',
        description: 'Layout of the step screen',
        variants: ['compact', 'two-column'],
      },
      {
        key: GATE,
        type: 'boolean',
        effective: ON,
        source: 'TENANT',
        flagId: set.flagId,
        revision: 1,
        owner: 'S02',
        description: 'Gates runProbe',
      },
    ]);
    expect((await list(userContext(tenantB))).items.map((v) => [v.key, v.source])).toEqual([
      [LAYOUT, 'GLOBAL'],
      [GATE, 'DEFAULT'],
    ]);
  });

  it('still names an expired override, whose value no longer applies', async () => {
    const id = ids.next('ffl');
    await tdb.postgres.sql(
      `INSERT INTO kernel.feature_flags
         (id, key, tenant_id, value, reason, updated_by, expires_at, revision)
       VALUES ($1, $2, $3, $4, 'Trial for one week', 'user:account-0001',
               '2026-12-01T00:00:00Z', 3)`,
      [id, GATE, tenantA, JSON.stringify(ON)],
    );
    const [, gate] = (await list(userContext(tenantA))).items;
    expect(gate).toMatchObject({ effective: OFF, source: 'DEFAULT', flagId: id, revision: 3 });
  });

  it('filters by prefix and pages by key', async () => {
    const runtime = await list(userContext(tenantA), { prefix: 'pos.runtime' });
    expect(runtime.items.map((v) => v.key)).toEqual([LAYOUT]);

    const first = await list(userContext(tenantA), {}, { limit: 1 });
    expect(first.items.map((v) => v.key)).toEqual([LAYOUT]);
    const second = await list(userContext(tenantA), {}, { limit: 1, cursor: first.nextCursor });
    expect(second.items.map((v) => v.key)).toEqual([GATE]);
    expect(second).not.toHaveProperty('nextCursor');
  });

  it('needs tenant.settings.manage', async () => {
    authz.deny('tenant.settings.manage');
    await expect(list(userContext(tenantA))).rejects.toMatchObject({
      stage: 'S9',
      code: 'FORBIDDEN',
    });
  });
});
