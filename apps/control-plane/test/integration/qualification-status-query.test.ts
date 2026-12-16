import type {
  AuthorizationService,
  Instant,
  QualificationStatusView,
  TenantId,
} from '@procedureos/contracts';
import { CursorCodec, QueryBus, QueryRegistry, Secret } from '@procedureos/kernel';
import { FakeFlagReader, createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase, FixedClock } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { persistDecision } from '../../src/modules/qualification/app/persist-decision.js';
import { registerQualificationQueries } from '../../src/modules/qualification/index.js';
import { migrationsThrough, provisionTenant } from './support/procedure-db.js';
import {
  decisionWrite,
  ids,
  plusDays,
  restrictedInput,
  sha,
  standardInput,
} from './support/qualification.js';

/**
 * `getQualificationStatus` through the query bus on a real database (S13 design §4.2): the current
 * record of a run with its scope label, validity, restrictions, conditions (owner, due date) and
 * authority label; `EXPIRED` once past; NOT_FOUND for a stranger, an unknown run and another tenant.
 */
const T0 = '2027-01-11T09:00:00.000Z' as Instant;
const READER = 'acct-reader';

let tdb: TestDatabase;
let tenant: TenantId;
let otherTenant: TenantId;
let now = T0;
let bus: QueryBus;

const authz: Pick<AuthorizationService, 'authorize'> = {
  authorize: (ctx) =>
    Promise.resolve(
      ctx.principal.type === 'USER' && ctx.principal.accountId === READER
        ? { allowed: true, policyVersionId: 'p1', evaluatedPrincipal: 'user', reasons: [] }
        : {
            allowed: false,
            code: 'FORBIDDEN',
            policyVersionId: 'p1',
            evaluatedPrincipal: 'user',
            reasons: ['NO_GRANT'],
          },
    ) as never,
};
const clock = { now: () => now } as unknown as FixedClock;

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
});
afterAll(async () => {
  await tdb.stop();
});
beforeEach(async () => {
  await tdb.reset();
  now = T0;
  tenant = await provisionTenant(tdb.postgres, 'cloud-a');
  otherTenant = await provisionTenant(tdb.postgres, 'cloud-b');
  const registry = registerQualificationQueries(new QueryRegistry(), {}).seal();
  bus = new QueryBus({
    registry,
    db: tdb.db,
    flags: new FakeFlagReader(),
    authz,
    cursors: new CursorCodec(new Secret([{ kid: 'k1', key: new Uint8Array(32).fill(7) }]), clock),
    audit: { append: () => Promise.reject(new Error('no audit')) },
    clock,
  });
});

const ctxFor = (account: string, tenantId: TenantId) =>
  trustedContext({
    tenantId,
    principal: { type: 'USER', accountId: account },
    correlationId: ids.next('cor'),
    receivedAt: now,
  });

async function ask(runId: string, account = READER, tenantId = tenant) {
  const answer = await bus.execute({
    routeName: 'getQualificationStatus',
    body: { query: 'getQualificationStatus', schemaVersion: '1', params: { runId } },
    ctx: ctxFor(account, tenantId),
  });
  return answer.result as QualificationStatusView;
}
async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error && 'code' in error) return String((error as { code: unknown }).code);
    throw error;
  }
  return 'OK';
}

async function decide(restricted: boolean) {
  const runId = ids.next('run');
  const facts = { scopeVersionId: ids.next('qsc'), identityKey: sha(2), at: T0, runId };
  const input = restricted ? restrictedInput(facts) : standardInput(facts);
  const write = decisionWrite(tenant, input);
  await tdb.db.withTenantTx(ctxFor('system', tenant), {}, (tx) => persistDecision(tx, write));
  return runId;
}

describe('getQualificationStatus', () => {
  it('returns the current record with scope label, validity and authority', async () => {
    const runId = await decide(false);
    const view = await ask(runId);
    expect(view.scope.label).toContain('supplier-1');
    expect(view.scope.label).toContain('component-1');
    expect(view.current).toMatchObject({
      runId,
      disposition: 'QUALIFIED',
      effectiveDisposition: 'QUALIFIED',
      isCurrent: true,
    });
    expect(view.current?.daysRemaining).toBeGreaterThan(0);
    expect(typeof view.authority?.boundaryLabel).toBe('string');
  });

  it('lists restrictions and conditions with owner and due date for a restricted record', async () => {
    const runId = await decide(true);
    const view = await ask(runId);
    expect(view.current?.disposition).toBe('QUALIFIED_WITH_RESTRICTIONS');
    expect(view.current?.restrictions.length).toBeGreaterThan(0);
    expect(view.current?.conditions.length).toBeGreaterThan(0);
    for (const c of view.current?.conditions ?? []) {
      expect(c.owner).toBeDefined();
      expect(c.dueAt).toBeDefined();
    }
  });

  it('reports EXPIRED once validity has passed', async () => {
    const runId = await decide(false);
    now = plusDays(T0, 800);
    const view = await ask(runId);
    expect(view.current?.effectiveDisposition).toBe('EXPIRED');
  });

  it('is NOT_FOUND for a stranger, an unknown run and another tenant', async () => {
    const runId = await decide(false);
    expect(await code(ask(runId, 'acct-stranger'))).toBe('NOT_FOUND');
    expect(await code(ask(ids.next('run')))).toBe('NOT_FOUND');
    expect(await code(ask(runId, READER, otherTenant))).toBe('NOT_FOUND');
  });
});
