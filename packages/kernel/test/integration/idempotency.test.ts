import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Instant, Ok, Principal, Sha256, TrustedContext, Tx } from '@procedureos/contracts';
import { txClient } from '../../src/db/tx.js';
import { KernelInvariantError } from '../../src/errors/invariant.js';
import { claimIdempotency, completeIdempotency } from '../../src/idempotency/store.js';
import type { ClaimOutcome, IdempotencyClaim } from '../../src/idempotency/store.js';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import { trustedContext } from '../../src/testing/context.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-017: insert-first idempotency (S02-AC-011, S02-AC-012; design §5.4, E-03, E-04). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const tenantId = ids.next('tnt');
const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const HASH_A = `sha256:${'a'.repeat(64)}` as Sha256;
const HASH_B = `sha256:${'b'.repeat(64)}` as Sha256;

const user: Principal = { type: 'USER', accountId: 'acc-1' };
const ctx = (principal: Principal = user): TrustedContext =>
  trustedContext({ tenantId, principal, correlationId: ids.next('cor') });

let keys = 0;
const newKey = () => {
  keys += 1;
  return `key-${String(keys).padStart(8, '0')}`;
};

const claimFor = (idempotencyKey: string, overrides: Partial<IdempotencyClaim> = {}) => ({
  command: 'createProcedure',
  idempotencyKey,
  requestHash: HASH_A,
  commandId: ids.next('cor').slice(4),
  retention: 'P7D' as const,
  now: NOW,
  ...overrides,
});

const okBody = (context: TrustedContext): Ok<unknown> => ({
  ok: true,
  result: { procedureId: 'prc_1' },
  correlationId: context.correlationId,
  revisions: { 'procedure:prc_1': 1 },
});

/** One command attempt: claim, then complete and commit when claimed. */
async function attempt(
  idempotencyKey: string,
  context: TrustedContext = ctx(),
  overrides: Partial<IdempotencyClaim> = {},
): Promise<ClaimOutcome> {
  return tdb.db.withTenantTx(context, {}, async (tx) => {
    const outcome = await claimIdempotency(tx, context, claimFor(idempotencyKey, overrides));
    if (outcome.kind === 'CLAIMED') {
      await completeIdempotency(tx, context, 'createProcedure', idempotencyKey, {
        status: 200,
        body: okBody(context),
      });
    }
    return outcome;
  });
}

const stored = async (idempotencyKey: string) =>
  tdb.postgres.sql<{ principal_key: string; expires_at: Date | null; response_bytes: number }>(
    `SELECT principal_key, expires_at, response_bytes FROM kernel.idempotency_records
      WHERE idempotency_key = $1 ORDER BY principal_key`,
    [idempotencyKey],
  );

/** Resolves when `pid` waits on a lock. */
async function waitForLock(pid: number): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const [row] = await tdb.postgres.sql<{ waiting: boolean }>(
      "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (row?.waiting === true) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`backend ${String(pid)} never waited on a lock`);
}

const backendPid = async (tx: Tx) =>
  (await txClient(tx).query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0;

/** Starts a claim in a second transaction and returns its outcome once it unblocks. */
function blockedClaim(idempotencyKey: string): {
  pid: Promise<number>;
  outcome: Promise<ClaimOutcome>;
} {
  let reportPid: (pid: number) => void = () => undefined;
  const pid = new Promise<number>((resolve) => {
    reportPid = resolve;
  });
  const context = ctx();
  const outcome = tdb.db.withTenantTx(context, {}, async (tx) => {
    reportPid(await backendPid(tx));
    const result = await claimIdempotency(tx, context, claimFor(idempotencyKey));
    if (result.kind === 'CLAIMED') {
      await completeIdempotency(tx, context, 'createProcedure', idempotencyKey, {
        status: 202,
        body: okBody(context),
      });
    }
    return result;
  });
  return { pid, outcome };
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('claimIdempotency', () => {
  it('claims a new key and replays the stored response for the same request', async () => {
    const key = newKey();
    const first = ctx();
    expect(await attempt(key, first)).toEqual({ kind: 'CLAIMED' });
    expect(await attempt(key)).toEqual({
      kind: 'REPLAY',
      response: { status: 200, body: okBody(first) },
    });
    const [row] = await stored(key);
    expect(row?.expires_at?.toISOString()).toBe('2026-12-18T10:00:00.000Z');
  });

  it('reports a key reused with a different request', async () => {
    const key = newKey();
    await attempt(key);
    expect(await attempt(key, ctx(), { requestHash: HASH_B })).toEqual({ kind: 'REUSED' });
  });

  it('keeps PERMANENT records without expiry', async () => {
    const key = newKey();
    await attempt(key, ctx(), { retention: 'PERMANENT' });
    expect((await stored(key))[0]?.expires_at).toBeNull();
  });

  it('scopes keys by principal (E-03)', async () => {
    const key = newKey();
    const agent: Principal = {
      type: 'AGENT_ON_BEHALF_OF_USER',
      accountId: 'acc-1',
      agent: 'ROVO',
      toolKey: 'create-procedure',
    };
    expect(await attempt(key)).toEqual({ kind: 'CLAIMED' });
    expect(await attempt(key, ctx(agent))).toEqual({ kind: 'CLAIMED' });
    expect(await attempt(key, ctx({ type: 'USER', accountId: 'acc-2' }))).toEqual({
      kind: 'CLAIMED',
    });
    expect((await stored(key)).map((r) => r.principal_key)).toEqual([
      'AGENT:ROVO:acc-1',
      'USER:acc-1',
      'USER:acc-2',
    ]);
  });

  it('stores nothing for an attempt that rolls back (S02-DR-043)', async () => {
    const key = newKey();
    const context = ctx();
    await expect(
      tdb.db.withTenantTx(context, {}, async (tx) => {
        await claimIdempotency(tx, context, claimFor(key));
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    expect(await stored(key)).toEqual([]);
    expect(await attempt(key)).toEqual({ kind: 'CLAIMED' });
  });

  it('blocks an in-flight duplicate, then replays once the first commits (E-04)', async () => {
    const key = newKey();
    const first = ctx();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let claimed: () => void = () => undefined;
    const isClaimed = new Promise<void>((resolve) => {
      claimed = resolve;
    });
    const firstTx = tdb.db.withTenantTx(first, {}, async (tx) => {
      await claimIdempotency(tx, first, claimFor(key));
      claimed();
      await held;
      await completeIdempotency(tx, first, 'createProcedure', key, {
        status: 200,
        body: okBody(first),
      });
    });
    await isClaimed;
    const duplicate = blockedClaim(key);
    await waitForLock(await duplicate.pid);
    release();
    await firstTx;
    expect(await duplicate.outcome).toEqual({
      kind: 'REPLAY',
      response: { status: 200, body: okBody(first) },
    });
  });

  it('lets a blocked duplicate claim once the first rolls back (E-04)', async () => {
    const key = newKey();
    const first = ctx();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let claimed: () => void = () => undefined;
    const isClaimed = new Promise<void>((resolve) => {
      claimed = resolve;
    });
    const firstTx = tdb.db.withTenantTx(first, {}, async (tx) => {
      await claimIdempotency(tx, first, claimFor(key));
      claimed();
      await held;
      throw new Error('rejected at S11');
    });
    await isClaimed;
    const duplicate = blockedClaim(key);
    await waitForLock(await duplicate.pid);
    release();
    await expect(firstTx).rejects.toThrow('rejected at S11');
    expect(await duplicate.outcome).toEqual({ kind: 'CLAIMED' });
    expect((await stored(key)).length).toBe(1);
  });

  it('fails a SERIALIZABLE claim that conflicts with a later commit, so the retry replays', async () => {
    const key = newKey();
    const context = ctx();
    const conflict = tdb.db.withTenantTx(context, { isolation: 'SERIALIZABLE' }, async (tx) => {
      await txClient(tx).query('SELECT 1');
      await attempt(key);
      return claimIdempotency(tx, context, claimFor(key));
    });
    await expect(conflict).rejects.toMatchObject({ code: '40001' });
    expect((await attempt(key)).kind).toBe('REPLAY');
  });
});

describe('completeIdempotency', () => {
  it('refuses responses over 64 KiB and keys that were never claimed', async () => {
    const context = ctx();
    const key = newKey();
    const big = { ...okBody(context), result: { blob: 'x'.repeat(65_536) } };
    const tooLarge = tdb.db.withTenantTx(context, {}, async (tx) => {
      await claimIdempotency(tx, context, claimFor(key));
      await completeIdempotency(tx, context, 'createProcedure', key, { status: 200, body: big });
    });
    await expect(tooLarge).rejects.toMatchObject({ invariant: 'idempotency.response_too_large' });

    const unclaimed = tdb.db.withTenantTx(context, {}, (tx) =>
      completeIdempotency(tx, context, 'createProcedure', newKey(), {
        status: 200,
        body: okBody(context),
      }),
    );
    await expect(unclaimed).rejects.toBeInstanceOf(KernelInvariantError);
    await expect(unclaimed).rejects.toMatchObject({ invariant: 'idempotency.not_claimed' });
  });
});
