import { GatewayError } from '@procedureos/atlassian-gateway';
import { SourceImported, SourceVersionDetected } from '@procedureos/contracts';
import type { Instant, TenantId } from '@procedureos/contracts';
import type { CommandOutcome } from '@procedureos/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FakePage } from '../../src/modules/source/__tests__/fakes/fake-confluence.js';
import {
  NORTHSTAR_CLAUSE_IDS,
  NORTHSTAR_SOP_ADF,
  NORTHSTAR_TITLE,
} from '../../src/modules/source/__tests__/fixtures/northstar-sop.js';
import { SITE_URL, ids, startSourceHarness, userContext } from './support/source-harness.js';
import type { SourceHarness } from './support/source-harness.js';

/**
 * T04-008 `importSource` over the kernel command bus, a migrated database, the Postgres blob
 * store and the fake Confluence port (S04 design §5.4): S04-AC-002 (idempotent re-import),
 * S04-AC-003 (foreign site, no request), S04-AC-004 (users only, audited), S04-AC-005 (no page
 * access, nothing kept), S04-AC-026 (size limits, continuation clauses), plus versions,
 * concurrency and the page-state checks.
 */
let h: SourceHarness;
let tenant: TenantId;
let page = 100;

const adf = (...paragraphs: string[]) =>
  JSON.stringify({
    type: 'doc',
    version: 1,
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  });

const NORTHSTAR = JSON.stringify(NORTHSTAR_SOP_ADF);

function newPage(overrides: Partial<FakePage> = {}, body = NORTHSTAR): FakePage {
  page += 1;
  const fake: FakePage = {
    pageId: String(page),
    spaceId: '9001',
    title: NORTHSTAR_TITLE,
    status: 'CURRENT',
    versions: [{ version: 1, editedAt: '2026-12-01T08:00:00.000Z' as Instant, adf: body }],
    ...overrides,
  };
  h.confluence.setPage(fake);
  return fake;
}

const byUrl = (pageId: string) => ({
  source: { kind: 'CONFLUENCE_URL', url: `${SITE_URL}/wiki/spaces/QA/pages/${pageId}/Title` },
});
const byId = (pageId: string) => ({ source: { kind: 'CONFLUENCE_PAGE', pageId } });

type Imported = {
  sourceId: string;
  snapshotId: string;
  sourceVersion: number;
  alreadyImported: boolean;
  contentHash: string;
  clauseCount: number;
  warnings: { code: string }[];
};

function ok(outcome: CommandOutcome): Imported {
  if (!outcome.ok) throw new Error(`rejected: ${outcome.rejection.code}`);
  return outcome.body.result as Imported;
}

function rejection(outcome: CommandOutcome) {
  if (outcome.ok) throw new Error('expected a rejection');
  return {
    code: outcome.rejection.code,
    fieldCodes: outcome.rejection.fieldErrors.map((e) => e.code),
    reason: outcome.rejection.reason,
  };
}

const count = async (table: string, where = 'TRUE', params: unknown[] = []) =>
  Number(
    (
      await h.tdb.postgres.sql<{ n: string }>(
        `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1 AND ${where}`,
        [tenant, ...params],
      )
    )[0]?.n,
  );

const events = (type: string) =>
  h.tdb.postgres.sql<{ envelope: { data: Record<string, unknown> } }>(
    `SELECT envelope FROM kernel.outbox_events WHERE tenant_id = $1 AND event_type = $2
      ORDER BY seq`,
    [tenant, type],
  );

beforeAll(async () => {
  h = await startSourceHarness();
  tenant = await h.provisionTenant('cloud-source-import');
}, 120_000);

afterAll(async () => {
  await h.stop();
});

beforeEach(() => {
  h.confluence.calls.length = 0;
});

describe('importSource', () => {
  it('imports a page by URL in one transaction, with IDs and hashes only in the event', async () => {
    const fake = newPage();
    const result = ok(await h.run(userContext(tenant), byUrl(fake.pageId)));
    expect(result).toMatchObject({ sourceVersion: 1, alreadyImported: false });
    expect(h.confluence.calls).toEqual([
      { method: 'getPageForImport', pageId: fake.pageId, as: 'USER' },
    ]);

    const anchors = await h.tdb.postgres.sql<{ anchor: string; lineage_key: string }>(
      `SELECT anchor, lineage_key FROM public.source_clauses WHERE snapshot_id = $1 ORDER BY seq`,
      [result.snapshotId],
    );
    expect(anchors).toHaveLength(result.clauseCount);
    const explicit = anchors.filter((a) => a.anchor.startsWith('id:'));
    expect(explicit.map((a) => a.anchor.slice(3))).toEqual(NORTHSTAR_CLAUSE_IDS);
    expect(explicit.every((a) => a.lineage_key === a.anchor)).toBe(true);

    const [snapshot] = await h.tdb.postgres.sql<Record<string, unknown>>(
      `SELECT raw_object_key, normalized_object_key, content_hash, storage_mode, matcher_version,
              retrieved_by_account_id, url FROM public.source_snapshots WHERE id = $1`,
      [result.snapshotId],
    );
    expect(snapshot).toMatchObject({
      content_hash: result.contentHash,
      storage_mode: 'FULL_SNAPSHOT',
      matcher_version: 'match@0.0.0',
      retrieved_by_account_id: '557058:quality-engineer',
      url: `${SITE_URL}/wiki/spaces/FAKE/pages/${fake.pageId}`,
    });
    expect(
      await count('public.source_blobs', 'object_key IN ($2, $3)', [
        snapshot?.['raw_object_key'],
        snapshot?.['normalized_object_key'],
      ]),
    ).toBe(2);
    expect(await count('public.source_sync_state', 'source_id = $2', [result.sourceId])).toBe(1);

    const [imported] = await events('SourceImported');
    const data = SourceImported.data.parse(imported?.envelope.data);
    expect(data).toMatchObject({ sourceId: result.sourceId, snapshotId: result.snapshotId });
    expect(JSON.stringify(imported)).not.toContain('Supplier');

    const audits = await h.tdb.postgres.sql<{ kind: string; action: string; payload: unknown }>(
      `SELECT kind, action, payload FROM kernel.audit_events
        WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY seq`,
      [tenant, result.sourceId],
    );
    expect(audits.map((a) => [a.kind, a.action])).toContainEqual(['TRANSITION', 'source.imported']);
    expect(JSON.stringify(audits)).not.toContain('Supplier');
  });

  it('returns the same snapshot for an imported version and writes nothing (S04-AC-002)', async () => {
    const fake = newPage();
    const first = ok(await h.run(userContext(tenant), byId(fake.pageId)));
    const before = {
      snapshots: await count('public.source_snapshots'),
      clauses: await count('public.source_clauses'),
      events: (await events('SourceImported')).length,
    };
    const again = ok(await h.run(userContext(tenant), byUrl(fake.pageId)));
    expect(again).toEqual({ ...first, alreadyImported: true });
    expect({
      snapshots: await count('public.source_snapshots'),
      clauses: await count('public.source_clauses'),
      events: (await events('SourceImported')).length,
    }).toEqual(before);
  });

  it('refuses a URL on another site without any request (S04-AC-003)', async () => {
    const fake = newPage();
    const outcome = await h.run(userContext(tenant), {
      source: {
        kind: 'CONFLUENCE_URL',
        url: `https://other-site.atlassian.net/wiki/spaces/QA/pages/${fake.pageId}`,
      },
    });
    expect(rejection(outcome)).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldCodes: ['CUSTOM:SOURCE_URL_FOREIGN_SITE'],
    });
    expect(h.confluence.calls).toEqual([]);
  });

  it.each([
    [{ type: 'AGENT_ON_BEHALF_OF_USER', accountId: 'u-1', agent: 'ROVO', toolKey: 'pos-import' }],
    [{ type: 'APP', reason: 'TRIGGER' }],
  ])('refuses %o and audits the rejection (S04-AC-004)', async (principal) => {
    const fake = newPage();
    const ctx = userContext(tenant, { principal: principal as never });
    expect(rejection(await h.run(ctx, byId(fake.pageId))).code).toBe('FORBIDDEN');
    expect(h.confluence.calls).toEqual([]);
    const rows = await h.tdb.postgres.sql<{ result: string }>(
      `SELECT result FROM kernel.audit_events
        WHERE tenant_id = $1 AND correlation_id = $2 AND kind = 'REJECTION'`,
      [tenant, ctx.correlationId],
    );
    expect(rows).toEqual([{ result: 'REJECTED' }]);
  });

  it('refuses a page the user cannot read and keeps nothing of it (S04-AC-005)', async () => {
    const fake = newPage({ readable: false, title: 'Restricted Plant Layout' });
    const ctx = userContext(tenant);
    expect(rejection(await h.run(ctx, byId(fake.pageId))).code).toBe('SOURCE_ACCESS_DENIED');
    expect(await count('public.sources', 'external_id = $2', [fake.pageId])).toBe(0);
    const rows = await h.tdb.postgres.sql(
      `SELECT * FROM kernel.audit_events WHERE tenant_id = $1 AND correlation_id = $2`,
      [tenant, ctx.correlationId],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('Restricted Plant');
  });

  it('maps upstream failures to their catalog codes', async () => {
    const fake = newPage();
    h.confluence.failNext(fake.pageId, new GatewayError('RATE_LIMITED'));
    expect(rejection(await h.run(userContext(tenant), byId(fake.pageId))).code).toBe(
      'RATE_LIMITED',
    );
    expect(rejection(await h.run(userContext(tenant), byId('999999'))).code).toBe('NOT_FOUND');
  });

  it('refuses a body over 5 MiB or over 2,000 clauses, naming the limit (S04-AC-026)', async () => {
    const huge = newPage({}, adf('x'.repeat(5 * 1024 * 1024 + 1)));
    expect(rejection(await h.run(userContext(tenant), byId(huge.pageId)))).toEqual({
      code: 'VALIDATION_FAILED',
      fieldCodes: ['CUSTOM:SOURCE_TOO_LARGE'],
      reason: 'SOURCE_TOO_LARGE:rawBodyBytes',
    });
    const many = Array.from({ length: 2001 }, (_, i) => `QS-${String(i + 1)} Record the reading.`);
    const crowded = newPage({}, adf(...many));
    expect(rejection(await h.run(userContext(tenant), byId(crowded.pageId)))).toMatchObject({
      reason: 'SOURCE_TOO_LARGE:clauses',
    });
    expect(
      await count('public.sources', 'external_id IN ($2, $3)', [huge.pageId, crowded.pageId]),
    ).toBe(0);
  });

  it('splits a 30,000-character paragraph into continuation clauses (S04-AC-026)', async () => {
    const long = Array.from({ length: 3000 }, () => 'Check it.').join(' ');
    const fake = newPage({}, adf(long));
    const result = ok(await h.run(userContext(tenant), byId(fake.pageId)));
    const clauses = await h.tdb.postgres.sql<{ structure_kind: string; text_length: number }>(
      `SELECT structure_kind, text_length FROM public.source_clauses WHERE snapshot_id = $1
        ORDER BY seq`,
      [result.snapshotId],
    );
    expect(clauses.map((c) => c.structure_kind)).toEqual(['PARAGRAPH', 'CONTINUATION']);
    expect(clauses.reduce((sum, c) => sum + c.text_length, 0)).toBeGreaterThanOrEqual(29_998);
    expect(result.warnings.map((w) => w.code)).toContain('CLAUSE_SPLIT');
  });

  it('imports a newer version as the current snapshot and records the detection', async () => {
    const fake = newPage();
    const v1 = ok(await h.run(userContext(tenant), byId(fake.pageId)));
    h.confluence.setPage({
      ...fake,
      versions: [
        ...fake.versions,
        { version: 3, editedAt: '2026-12-05T08:00:00.000Z' as Instant, adf: adf('SQ-1.1 New.') },
      ],
    });
    const v3 = ok(await h.run(userContext(tenant), byId(fake.pageId)));
    expect(v3).toMatchObject({ sourceId: v1.sourceId, sourceVersion: 3, alreadyImported: false });
    const [source] = await h.tdb.postgres.sql(
      `SELECT current_snapshot_id, latest_imported_version, revision FROM public.sources
        WHERE id = $1`,
      [v1.sourceId],
    );
    expect(source).toEqual({
      current_snapshot_id: v3.snapshotId,
      latest_imported_version: 3,
      revision: '2',
    });
    const [snapshot] = await h.tdb.postgres.sql(
      `SELECT predecessor_snapshot_id FROM public.source_snapshots WHERE id = $1`,
      [v3.snapshotId],
    );
    expect(snapshot).toEqual({ predecessor_snapshot_id: v1.snapshotId });
    const detected = (await events('SourceVersionDetected')).map((e) =>
      SourceVersionDetected.data.parse(e.envelope.data),
    );
    expect(detected.filter((d) => d.sourceId === v1.sourceId)).toEqual([
      expect.objectContaining({
        priorVersion: 1,
        newVersion: 3,
        skippedVersions: 1,
        lastImportedVersion: 1,
        observedVia: 'IMPORT',
      }),
    ]);
  });

  it('checks the expected version, the page state and the clause pattern', async () => {
    const fake = newPage();
    expect(
      rejection(await h.run(userContext(tenant), { ...byId(fake.pageId), expectedVersion: 2 })),
    ).toMatchObject({ code: 'PRECONDITION_FAILED', fieldCodes: ['CUSTOM:SOURCE_VERSION_CHANGED'] });
    const draft = newPage({ status: 'DRAFT' });
    expect(rejection(await h.run(userContext(tenant), byId(draft.pageId)))).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldCodes: ['CUSTOM:SOURCE_NOT_PUBLISHED'],
    });
    h.confluence.calls.length = 0;
    expect(
      rejection(
        await h.run(userContext(tenant), { ...byId(fake.pageId), clauseIdPattern: '(a)(b)' }),
      ),
    ).toMatchObject({ fieldCodes: ['CUSTOM:CLAUSE_PATTERN_INVALID'] });
    expect(h.confluence.calls).toEqual([]);
    const archived = newPage({ status: 'ARCHIVED' });
    const result = ok(await h.run(userContext(tenant), byId(archived.pageId)));
    expect(result.warnings[0]).toEqual({ code: 'SOURCE_ARCHIVED' });
  });

  it('keeps a custom clause pattern for later imports', async () => {
    const fake = newPage({}, adf('Rule 7: wear gloves at all times here.'));
    const result = ok(
      await h.run(userContext(tenant), {
        ...byId(fake.pageId),
        clauseIdPattern: '^Rule (\\d+):',
      }),
    );
    const [clause] = await h.tdb.postgres.sql(
      `SELECT anchor FROM public.source_clauses WHERE snapshot_id = $1`,
      [result.snapshotId],
    );
    expect(clause).toEqual({ anchor: 'id:7' });
    const [source] = await h.tdb.postgres.sql(
      `SELECT clause_id_pattern FROM public.sources WHERE id = $1`,
      [result.sourceId],
    );
    expect(source).toEqual({ clause_id_pattern: '^Rule (\\d+):' });
  });

  it('serializes concurrent first imports of one page on one snapshot', async () => {
    const fake = newPage();
    const results = (
      await Promise.all([
        h.run(userContext(tenant), byId(fake.pageId)),
        h.run(userContext(tenant), byId(fake.pageId)),
        h.run(userContext(tenant), byId(fake.pageId)),
      ])
    ).map(ok);
    expect(new Set(results.map((r) => r.snapshotId)).size).toBe(1);
    expect(results.filter((r) => !r.alreadyImported)).toHaveLength(1);
    expect(await count('public.sources', 'external_id = $2', [fake.pageId])).toBe(1);
  });

  it('keeps tenants apart: the same page is a separate source per tenant', async () => {
    const fake = newPage();
    const other = await h.provisionTenant(`cloud-source-import-${ids.next('cor').slice(-6)}`);
    const a = ok(await h.run(userContext(tenant), byId(fake.pageId)));
    const b = ok(await h.run(userContext(other), byId(fake.pageId)));
    expect(b.sourceId).not.toBe(a.sourceId);
    expect(b.alreadyImported).toBe(false);
  });
});
