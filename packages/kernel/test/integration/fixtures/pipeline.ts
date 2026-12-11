import type { Instant, Ok, PrefixedId, TenantId, TrustedContext } from '@procedureos/contracts';
import { AggregateLockRegistry } from '../../../src/db/aggregate-locks.js';
import { completeIdempotency } from '../../../src/idempotency/store.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import type { AnyCommandDefinition, CommandRegistry } from '../../../src/pipeline/registry.js';
import { admitCommand } from '../../../src/pipeline/admission.js';
import type { Admission } from '../../../src/pipeline/admission.js';
import { runPreflight } from '../../../src/pipeline/preflight.js';
import { commandTxOptions } from '../../../src/pipeline/stages/s07-transaction.js';
import type { FakeAuthorizationService } from '../../../src/testing/authorization.js';
import { trustedContext } from '../../../src/testing/context.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import { FakeFlagReader } from '../../../src/testing/flags.js';

/** Aggregate tables for S8–S11 tests: tenant RLS, `id` and `revision`. */
export const AGGREGATE_SQL = `
  CREATE TABLE public.it_procedures (id text PRIMARY KEY, tenant_id text NOT NULL, revision bigint NOT NULL);
  CREATE TABLE public.it_runs (id text PRIMARY KEY, tenant_id text NOT NULL, revision bigint NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_procedures');
  SELECT kernel.apply_mutable('public.it_procedures');
  SELECT kernel.apply_tenant_rls('public.it_runs');
  SELECT kernel.apply_mutable('public.it_runs');`;

export const NOW = '2026-12-11T10:00:00.000Z' as Instant;
export const ids = new UlidGenerator();

export function aggregateLocks(): AggregateLockRegistry {
  const locks = new AggregateLockRegistry();
  locks.register({ aggregate: 'procedure', table: 'public.it_procedures' });
  locks.register({ aggregate: 'run', table: 'public.it_runs' });
  return locks;
}

export async function seed(
  tdb: TestDatabase,
  table: 'it_procedures' | 'it_runs',
  tenantId: TenantId,
  id: PrefixedId<'prc'> | PrefixedId<'run'>,
  revision: number,
): Promise<void> {
  await tdb.postgres.sql(
    `INSERT INTO public.${table} (id, tenant_id, revision) VALUES ($1, $2, $3)`,
    [id, tenantId, revision],
  );
}

let keys = 0;
export function envelope(
  command: string,
  payload: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  keys += 1;
  return {
    command,
    schemaVersion: '1',
    commandId: ids.next('cor').slice(4),
    idempotencyKey: `it-key-${String(keys).padStart(6, '0')}`,
    payload,
    ...overrides,
  };
}

export const contextFor = (tenantId: TenantId): TrustedContext =>
  trustedContext({ tenantId, correlationId: ids.next('cor') });

export type Harness = {
  readonly tdb: () => TestDatabase;
  readonly registry: CommandRegistry;
  readonly locks: AggregateLockRegistry;
};

const okBody = (ctx: TrustedContext): Ok<unknown> => ({
  ok: true,
  result: null,
  correlationId: ctx.correlationId,
});

/**
 * S3–S11 for one request, then completes the idempotency record and commits when admitted: the
 * part of the bus that T02-018 adds is stood in for by `completeIdempotency`.
 */
export async function admit(
  harness: Harness,
  body: Record<string, unknown>,
  ctx: TrustedContext,
  authz: FakeAuthorizationService,
): Promise<Admission> {
  const preflight = await runPreflight({
    registry: harness.registry,
    routeName: String(body['command']),
    body,
    ctx,
    flags: new FakeFlagReader(),
  });
  const definition: AnyCommandDefinition = preflight.definition;
  return harness.tdb().db.withTenantTx(ctx, commandTxOptions(definition), async (tx) => {
    const admission = await admitCommand(tx, {
      preflight,
      ctx,
      authz,
      locks: harness.locks,
      now: NOW,
    });
    if (admission.kind === 'ADMITTED') {
      await completeIdempotency(tx, ctx, definition.name, preflight.envelope.idempotencyKey, {
        status: 200,
        body: okBody(ctx),
      });
    }
    return admission;
  });
}

export async function storedKeys(tdb: TestDatabase, key: unknown): Promise<number> {
  const rows = await tdb.postgres.sql<{ n: string }>(
    'SELECT count(*) AS n FROM kernel.idempotency_records WHERE idempotency_key = $1',
    [key],
  );
  return Number(rows[0]?.n ?? 0);
}
