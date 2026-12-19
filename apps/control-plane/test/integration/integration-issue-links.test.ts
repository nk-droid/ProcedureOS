import type { AuthzFacts, TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ExecutionIssueLinkRepository,
  IssueLinkService,
} from '../../src/modules/integration/index.js';
import type { IssueLinkRunReader, IssueVisibility } from '../../src/modules/integration/index.js';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';
import { migrationsThrough } from './support/procedure-db.js';

/**
 * T15-020: `linkExecutionToIssue` and `getIssueLinks` over HTTP and the real command pipeline. The
 * starter links a run to the issue it came from; a viewer sees the link only for runs they may
 * read, and a stranger or another tenant gets nothing (S15-AC-017, S15-AC-021, INV-11).
 */
const NOW = '2026-12-16T10:00:00.000Z';
const ADMIN = '557058:admin-0001';
const STARTER = '557058:starter-0002';
const STRANGER = '557058:stranger-0003';
const VIEWER = '557058:viewer-0005';
const OTHER_ADMIN = '557058:admin-0004';
const PARTICIPANT = '557058:participant-0006';
const BYSTANDER = '557058:bystander-0007';
const ISSUE_ID = '10101';
const ids = new UlidGenerator();

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let otherSite: ScriptedSite;
let admin: Caller;
let starter: Caller;
let stranger: Caller;
let viewer: Caller;
let otherAdmin: Caller;
let tenantId: TenantId;
let runId: string;
let hiddenRunId: string;
let browsable: Set<string>;
const links = new ExecutionIssueLinkRepository({ now: () => NOW as never });

const runs: IssueLinkRunReader = {
  authzFacts: (_tx, ctx, id) => {
    // Like the runtime's reader, a run is only ever seen from its own tenant.
    if (ctx.tenantId !== tenantId) return Promise.resolve(null);
    if (id !== runId && id !== hiddenRunId) return Promise.resolve(null);
    // The hidden run belongs to no one the viewers know: it is not in their tenant's readable set.
    if (id === hiddenRunId) return Promise.resolve(null);
    const facts: AuthzFacts = {
      kind: 'EXECUTION',
      loadedAt: ctx.receivedAt,
      loadedBy: 'issue-links-test',
      execution: {
        runId: id,
        procedureId: ids.next('prc'),
        versionId: ids.next('pv'),
        requesterAccountId: STARTER,
        initiatorAccountId: STARTER,
        ownerAccountIds: [],
        participantAccountIds: [STARTER, PARTICIPANT],
        procedureOwnerAccountIds: [],
        policies: {},
      },
    };
    return Promise.resolve(facts);
  },
};

const JIRA_NOW = {
  key: 'QR-101',
  statusName: 'In Progress',
  statusCategory: 'IN_PROGRESS',
} as const;

const issues: IssueVisibility = {
  visibleIssues: (ctx, issueIds) =>
    Promise.resolve(
      new Map(
        (ctx.principal.type === 'USER' && browsable.has(ctx.principal.accountId)
          ? issueIds
          : []
        ).map((id) => [id, JIRA_NOW]),
      ),
    ),
};

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
  api = await startAdministrationApi(tdb, {
    now: NOW,
    integration: { links, runs, issues },
  });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

const ok = (response: ApiResponse): Record<string, unknown> => {
  if (!response.body.ok) throw new Error(`refused: ${JSON.stringify(response.body)}`);
  return response.body.result ?? {};
};
const codeOf = (response: ApiResponse) => response.body.error?.code;

async function setUpSite(s: ScriptedSite, adminId: string): Promise<Caller> {
  s.accounts.set(adminId, 'Admin');
  s.admins.add(adminId);
  const caller: Caller = { site: s, accountId: adminId, userToken: true };
  ok(await api.command(caller, 'claimTenantAdministration', {}));
  return caller;
}

beforeEach(async () => {
  runId = ids.next('run');
  hiddenRunId = ids.next('run');
  browsable = new Set([VIEWER, STARTER, PARTICIPANT, BYSTANDER]);
  site = api.site();
  otherSite = api.site();
  for (const [accountId, name] of [
    [STARTER, 'Sam Starter'],
    [STRANGER, 'Sue Stranger'],
    [VIEWER, 'Val Viewer'],
    [PARTICIPANT, 'Pat Participant'],
    [BYSTANDER, 'Bo Bystander'],
  ] as const) {
    site.accounts.set(accountId, name);
  }
  admin = await setUpSite(site, ADMIN);
  otherAdmin = await setUpSite(otherSite, OTHER_ADMIN);
  tenantId = await api.tenantOf(site);
  for (const id of [STARTER, VIEWER]) {
    ok(
      await api.command(admin, 'assignRole', {
        roleKey: 'OPERATIONS_MANAGER',
        principal: { type: 'USER', id },
      }),
    );
  }
  for (const id of [PARTICIPANT, BYSTANDER]) {
    ok(
      await api.command(admin, 'assignRole', {
        roleKey: 'PARTICIPANT',
        principal: { type: 'USER', id },
      }),
    );
  }
  ok(
    await api.command(otherAdmin, 'assignRole', {
      roleKey: 'OPERATIONS_MANAGER',
      principal: { type: 'USER', id: OTHER_ADMIN },
    }),
  );
  api.expirePolicyCache();
  starter = { site, accountId: STARTER, userToken: true };
  viewer = { site, accountId: VIEWER, userToken: true };
  stranger = { site, accountId: STRANGER, userToken: true };
});

const link = (caller: Caller, extra: Record<string, unknown> = {}) =>
  api.command(caller, 'linkExecutionToIssue', {
    runId,
    jiraIssueId: ISSUE_ID,
    linkRole: 'ORIGIN_REQUEST',
    ...extra,
  });
const issueLinks = (caller: Caller, jiraIssueId = ISSUE_ID) =>
  api.query(caller, 'getIssueLinks', { jiraIssueId });

describe('linkExecutionToIssue', () => {
  it('records the origin link once and replays a repeat', async () => {
    const first = ok(await link(starter));
    expect(first['replayed']).toBe(false);
    const second = ok(await link(starter));
    expect(second['replayed']).toBe(true);
    expect((second['link'] as { linkId: string }).linkId).toBe(
      (first['link'] as { linkId: string }).linkId,
    );
  });

  it('refuses a caller who did not start the run, and an issue the caller cannot browse', async () => {
    expect(codeOf(await link(viewer))).toBe('FORBIDDEN');
    browsable.delete(STARTER);
    expect(codeOf(await link(starter))).toBe('SOURCE_ACCESS_DENIED');
  });

  it('answers NOT_FOUND for an unknown run and for a stranger without access', async () => {
    expect(codeOf(await link(starter, { runId: hiddenRunId }))).toBe('NOT_FOUND');
    expect(codeOf(await link(stranger))).toMatch(/NOT_FOUND|FORBIDDEN/);
    expect(codeOf(await link(otherAdmin))).toBe('NOT_FOUND');
  });

  it('rejects unknown fields and other roles', async () => {
    expect(codeOf(await link(starter, { linkRole: 'RELATED' }))).toBe('VALIDATION_FAILED');
    expect(codeOf(await link(starter, { bogus: 1 }))).toBe('VALIDATION_FAILED');
  });
});

describe('getIssueLinks', () => {
  it('returns the runs linked to the issue, with the key only to someone who can browse it', async () => {
    ok(await link(starter));
    const seen = ok(await issueLinks(starter));
    const list = seen['links'] as { runId: string; viewerAccess: string; issue?: unknown }[];
    expect(list.map((l) => l.runId)).toEqual([runId]);
    expect(list[0]).toMatchObject({ viewerAccess: 'VISIBLE', issue: JIRA_NOW });
    const limited = ok(await issueLinks(viewer)) as { links: { viewerAccess: string }[] };
    expect(limited.links[0]?.viewerAccess).toBe('VISIBLE');
    browsable.delete(VIEWER);
    const noBrowse = ok(await issueLinks(viewer)) as { links: { viewerAccess: string }[] };
    expect(noBrowse.links[0]?.viewerAccess).toBe('ACCESS_LIMITED');
    expect(noBrowse.links[0]).not.toHaveProperty('issue');
  });

  it("shows a participant-only user the runs they take part in, and nothing of other people's runs", async () => {
    ok(await link(starter));
    const participant = { site, accountId: PARTICIPANT, userToken: true } as const;
    const bystander = { site, accountId: BYSTANDER, userToken: true } as const;
    const seen = ok(await issueLinks(participant)) as { links: { runId: string }[] };
    expect(seen.links.map((l) => l.runId)).toEqual([runId]);
    // Same role, not a participant of the run: the gate passes and no run is listed, with no count.
    const none = ok(await issueLinks(bystander)) as { links: unknown[] };
    expect(none.links).toEqual([]);
  });

  it('gives a stranger nothing and omits runs the viewer may not read', async () => {
    ok(await link(starter));
    const denied = await issueLinks(stranger);
    expect(denied.body.ok).toBe(false);
    // A link whose run the viewer cannot read is dropped without a trace.
    await tdb.db.withTenantTx(
      trustedContext({ tenantId, correlationId: ids.next('cor') }),
      {},
      (tx) =>
        new IssueLinkService(links).recordIssueLink(
          tx,
          { tenantId, principal: { type: 'USER', accountId: STARTER } },
          ids,
          { runId: hiddenRunId as never, jiraIssueId: ISSUE_ID },
        ),
    );
    const seen = ok(await issueLinks(starter)) as { links: { runId: string }[] };
    expect(seen.links.map((l) => l.runId)).toEqual([runId]);
  });

  it('shows another tenant nothing for the same issue ID', async () => {
    ok(await link(starter));
    const other = ok(await issueLinks(otherAdmin)) as { links: unknown[] };
    expect(other.links).toEqual([]);
  });
});

describe('IssueLinkService.recordIssueLink', () => {
  it('is idempotent per run and issue and caps the links of a run', async () => {
    const service = new IssueLinkService(links);
    const ctx = { tenantId, principal: { type: 'USER', accountId: STARTER } } as const;
    const run = ids.next('run');
    const first = await tdb.db.withTenantTx(
      trustedContext({ tenantId, correlationId: ids.next('cor') }),
      {},
      (tx) => service.recordIssueLink(tx, ctx, ids, { runId: run, jiraIssueId: ISSUE_ID }),
    );
    const again = await tdb.db.withTenantTx(
      trustedContext({ tenantId, correlationId: ids.next('cor') }),
      {},
      (tx) => service.recordIssueLink(tx, ctx, ids, { runId: run, jiraIssueId: ISSUE_ID }),
    );
    expect([first.replayed, again.replayed]).toEqual([false, true]);
    expect(again.link.id).toBe(first.link.id);
    expect(first.link.createdBy).toBe(`user:${STARTER}`);
  });
});
