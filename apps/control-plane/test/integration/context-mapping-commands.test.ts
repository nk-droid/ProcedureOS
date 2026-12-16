import type { Instant, TenantId } from '@procedureos/contracts';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SubjectResolution } from '../../src/modules/context/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type { AdministrationApi, Caller, ScriptedSite } from './support/administration-api.js';

/**
 * T05-009 (thin): `proposeSubjectMapping` and `reviewSubjectMapping` over HTTP, as `main-api.ts`
 * composes them (S05-AC-004 flagging, S05-AC-005 review; S05-DR-053, -054; INV-04).
 */
const NOW = '2026-12-16T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const PROPOSER = '557058:proposer-0002';
const REVIEWER = '557058:reviewer-0003';
const STRANGER = '557058:stranger-0009';

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let tenantId: TenantId;
const as = (accountId: string): Caller => ({ site, accountId });

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW });
}, 120_000);
afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(async () => {
  site = api.site();
  for (const [id, name] of [
    [ADMIN, 'Ada Admin'],
    [PROPOSER, 'Pia Proposer'],
    [REVIEWER, 'Rae Reviewer'],
    [STRANGER, 'Sam Stranger'],
  ] as const) {
    site.accounts.set(id, name);
  }
  site.admins.add(ADMIN);
  const admin: Caller = { site, accountId: ADMIN, userToken: true };
  const claimed = await api.command(admin, 'claimTenantAdministration', {});
  if (!claimed.body.ok) throw new Error(JSON.stringify(claimed.body));
  tenantId = await api.tenantOf(site);
  // The proposer is an author and also a control owner, so only separation of duties stops
  // them from reviewing their own proposal.
  for (const [roleKey, id] of [
    ['PROCEDURE_AUTHOR', PROPOSER],
    ['PUBLISHER_CONTROL_OWNER', PROPOSER],
    ['PUBLISHER_CONTROL_OWNER', REVIEWER],
  ] as const) {
    const done = await api.command(admin, 'assignRole', {
      roleKey,
      principal: { type: 'USER', id },
    });
    if (!done.body.ok) throw new Error(JSON.stringify(done.body));
  }
  api.expirePolicyCache();
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const proposal = (over: Record<string, unknown> = {}) => ({
  canonicalKind: 'SUPPLIER_SITE',
  canonicalId: 'SUP-ACME-SITE-01',
  externalSystem: 'JIRA',
  externalRefType: 'JIRA_FIELD_VALUE',
  externalFieldKey: 'supplierDisplayText',
  externalValue: 'Acme Site A',
  rationale: 'Display name confirmed against the Acme site list.',
  validFrom: '2026-12-01T00:00:00.000Z',
  ...over,
});

const propose = (over: Record<string, unknown> = {}, who = PROPOSER) =>
  api.command(as(who), 'proposeSubjectMapping', proposal(over));
const review = (mappingId: unknown, decision = 'APPROVE', who = REVIEWER) =>
  api.command(as(who), 'reviewSubjectMapping', {
    mappingId,
    decision,
    rationale: 'Checked against the site list.',
  });

const proposed = async (over: Record<string, unknown> = {}) => {
  const res = await propose(over);
  if (!res.body.ok) throw new Error(JSON.stringify(res.body));
  return String(res.body.result?.['mappingId']);
};

const resolve = (value = 'Acme Site A') =>
  tdb.db.withReadTx(trustedContext({ tenantId }), (tx) =>
    new SubjectResolution().resolveSubject(tx, tenantId, {
      canonicalKind: 'SUPPLIER_SITE',
      externalSystem: 'JIRA',
      externalRefType: 'JIRA_FIELD_VALUE',
      externalFieldKey: 'supplierDisplayText',
      externalValue: value,
      at: '2026-12-16T10:00:00.000Z' as Instant,
    }),
  );

describe('proposeSubjectMapping', () => {
  it('records an establishing proposal as PENDING_REVIEW that resolves nothing yet', async () => {
    const res = await propose();
    expect(res.body.ok).toBe(true);
    expect(res.body.result).toMatchObject({ status: 'PENDING_REVIEW', conflictsWith: [] });
    expect((await resolve()).state).toBe('UNMAPPED');
  });

  it('refuses a caller who cannot author, and a validation failure on a short rationale', async () => {
    expect((await propose({}, STRANGER)).body.ok).toBe(false);
    const short = await propose({ rationale: 'too short' });
    expect(short.body.error?.code).toBe('VALIDATION_FAILED');
  });

  it('records a candidate as ACTIVE that never establishes identity', async () => {
    const res = await propose({ mappingMethod: 'UNREVIEWED_CANDIDATE' });
    expect(res.body.result).toMatchObject({ status: 'ACTIVE' });
    const resolved = await resolve();
    expect(resolved.state).toBe('CANDIDATE_ONLY');
    expect(resolved.canonicalIds).toEqual([]);
    expect(resolved.candidates).toHaveLength(1);
  });
});

describe('reviewSubjectMapping', () => {
  it('refuses the proposer reviewing their own mapping (separation of duties)', async () => {
    const id = await proposed();
    const res = await review(id, 'APPROVE', PROPOSER);
    expect(res.body.ok).toBe(false);
    const [row] = await sql<{ status: string }>(
      'SELECT status FROM public.subject_mappings WHERE id = $1 AND tenant_id = $2',
      [id, tenantId],
    );
    expect(row?.status).toBe('PENDING_REVIEW');
  });

  it('refuses a reviewer without the control-owner permission', async () => {
    const id = await proposed();
    expect((await review(id, 'APPROVE', STRANGER)).body.ok).toBe(false);
  });

  it('approves into a REVIEWED_MAPPING version and resolves the value', async () => {
    const id = await proposed();
    const res = await review(id);
    expect(res.body.error).toBeUndefined();
    expect(res.body.result).toMatchObject({
      status: 'ACTIVE',
      version: 2,
      conflictStatus: 'NONE',
      conflictingMappingIds: [],
    });
    const rows = await sql<{ status: string; mapping_method: string; reviewed_by: string | null }>(
      'SELECT status, mapping_method, reviewed_by FROM public.subject_mappings WHERE tenant_id = $1 ORDER BY version',
      [tenantId],
    );
    expect(rows).toEqual([
      { status: 'PENDING_REVIEW', mapping_method: 'REVIEWED_MAPPING', reviewed_by: null },
      { status: 'ACTIVE', mapping_method: 'REVIEWED_MAPPING', reviewed_by: `user:${REVIEWER}` },
    ]);
    const resolved = await resolve();
    expect(resolved).toMatchObject({ state: 'RESOLVED', canonicalIds: ['SUP-ACME-SITE-01'] });
  });

  it('rejects a proposal, and a decided proposal is stale', async () => {
    const id = await proposed();
    expect((await review(id, 'REJECT')).body.result).toMatchObject({ status: 'REJECTED' });
    const again = await review(id);
    expect(again.body.error?.code).toBe('CONFLICT_STALE_REVISION');
    expect((await resolve()).state).toBe('UNMAPPED');
  });

  it('flags every row when a second canonical ID is established for the same value', async () => {
    const first = await proposed();
    expect((await review(first)).body.ok).toBe(true);
    const second = await propose({ canonicalId: 'SUP-ACME-SITE-02' });
    expect(second.body.result?.['conflictsWith']).toHaveLength(1);
    const res = await review(second.body.result?.['mappingId']);
    expect(res.body.result).toMatchObject({
      status: 'ACTIVE',
      conflictStatus: 'CONFLICT_DETECTED',
    });
    expect(res.body.result?.['conflictingMappingIds']).toHaveLength(2);
    const flagged = await sql<{ canonical_id: string; conflict_status: string }>(
      `SELECT canonical_id, conflict_status FROM public.subject_mappings
        WHERE tenant_id = $1 AND status = 'ACTIVE' ORDER BY canonical_id`,
      [tenantId],
    );
    expect(flagged).toEqual([
      { canonical_id: 'SUP-ACME-SITE-01', conflict_status: 'CONFLICT_DETECTED' },
      { canonical_id: 'SUP-ACME-SITE-02', conflict_status: 'CONFLICT_DETECTED' },
    ]);
    // Two canonical IDs for one value never resolve: the state is AMBIGUOUS, not a choice.
    expect((await resolve()).state).toBe('AMBIGUOUS');
  });

  it('flags both rows when two conflicting approvals run concurrently (E14)', async () => {
    const a = await proposed();
    const b = await proposed({ canonicalId: 'SUP-ACME-SITE-02' });
    const [ra, rb] = await Promise.all([review(a), review(b)]);
    expect(ra.body.error).toBeUndefined();
    expect(rb.body.error).toBeUndefined();
    const rows = await sql<{ conflict_status: string }>(
      `SELECT conflict_status FROM public.subject_mappings
        WHERE tenant_id = $1 AND status = 'ACTIVE'`,
      [tenantId],
    );
    expect(rows).toEqual([
      { conflict_status: 'CONFLICT_DETECTED' },
      { conflict_status: 'CONFLICT_DETECTED' },
    ]);
  });

  it('refuses a second establishing mapping of the same canonical ID', async () => {
    expect((await review(await proposed())).body.ok).toBe(true);
    const dup = await propose();
    expect(dup.body.error?.code).toBe('PRECONDITION_FAILED');
  });

  it('writes an outbox event per change and audits the review', async () => {
    const id = await proposed();
    await review(id);
    const events = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM kernel.outbox_events WHERE tenant_id = $1 AND event_type = 'SubjectMappingChanged'`,
      [tenantId],
    );
    expect(Number(events[0]?.n)).toBe(2);
    const audit = await sql<{ n: string }>(
      `SELECT count(*)::text AS n FROM kernel.audit_events WHERE tenant_id = $1 AND action = 'reviewSubjectMapping'`,
      [tenantId],
    );
    expect(Number(audit[0]?.n)).toBeGreaterThanOrEqual(1);
  });
});
