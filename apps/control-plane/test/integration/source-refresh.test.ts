import { GatewayError } from '@procedureos/atlassian-gateway';
import { SourceVersionDetected } from '@procedureos/contracts';
import type { Instant, TenantId } from '@procedureos/contracts';
import type { CommandOutcome } from '@procedureos/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FakePage } from '../../src/modules/source/__tests__/fakes/fake-confluence.js';
import {
  NORTHSTAR_SOP_ADF,
  NORTHSTAR_TITLE,
} from '../../src/modules/source/__tests__/fixtures/northstar-sop.js';
import { startSourceHarness, userContext } from './support/source-harness.js';
import type { SourceHarness } from './support/source-harness.js';

/**
 * T04-020 `refreshSource` and T04-016 `diffSourceSnapshots` over the kernel buses, a migrated
 * database and the fake Confluence port (no live calls): the demo's change story, a page edited
 * after its import, checked as the user, imported as a second snapshot and compared.
 */
let h: SourceHarness;
let tenant: TenantId;

type Block = { type: string; content?: { type?: string; text?: string }[] };
type Doc = { content: Block[] };

const textOf = (block: Block): string => (block.content ?? []).map((c) => c.text ?? '').join('');
const headingFor = (doc: Doc, id: string) =>
  doc.content.findIndex((b) => b.type === 'heading' && textOf(b).startsWith(`[${id}]`));

/** v1.1: SQ-1.2 reworded, SQ-1.1 removed, SQ-9.9 added; every other clause as it was. */
function editedPage(): string {
  const doc = structuredClone(NORTHSTAR_SOP_ADF) as Doc;
  const reword = headingFor(doc, 'SQ-1.2') + 1;
  const block = doc.content[reword];
  if (block === undefined) throw new Error('fixture changed');
  block.content = [
    { type: 'text', text: 'A supplier-level status is a summary only and needs a site review.' },
  ];
  const gone = headingFor(doc, 'SQ-1.1');
  doc.content.splice(gone, 2);
  doc.content.push(
    {
      type: 'heading',
      content: [
        {
          type: 'inlineExtension',
          attrs: {
            extensionType: 'com.atlassian.confluence.macro.core',
            extensionKey: 'anchor',
            parameters: { macroParams: { '': { value: 'SQ-9.9' } } },
          },
        } as never,
        { type: 'text', text: '[SQ-9.9] First article inspection' },
      ],
      attrs: { level: 3 },
    } as Block,
    {
      type: 'paragraph',
      content: [{ type: 'text', text: 'A first article inspection must pass before supply.' }],
    },
  );
  return JSON.stringify(doc);
}

let pageNo = 700;
function newPage(): FakePage {
  pageNo += 1;
  const page: FakePage = {
    pageId: String(pageNo),
    spaceId: '9001',
    title: NORTHSTAR_TITLE,
    status: 'CURRENT',
    versions: [
      {
        version: 1,
        editedAt: '2026-12-01T08:00:00.000Z' as Instant,
        adf: JSON.stringify(NORTHSTAR_SOP_ADF),
      },
    ],
  };
  h.confluence.setPage(page);
  return page;
}

function publishV2(page: FakePage): void {
  h.confluence.setPage({
    ...page,
    versions: [
      ...page.versions,
      { version: 2, editedAt: '2026-12-15T10:00:00.000Z' as Instant, adf: editedPage() },
    ],
  });
}

function ok<T extends object>(outcome: CommandOutcome, _shape?: T): T {
  if (!outcome.ok) throw new Error(`rejected: ${outcome.rejection.code}`);
  return outcome.body.result as T;
}

const rejectionCode = (outcome: CommandOutcome): string =>
  outcome.ok ? 'ACCEPTED' : outcome.rejection.code;

type Imported = { sourceId: string; snapshotId: string };
type Refreshed = {
  sourceId: string;
  latestKnownVersion: number;
  lastImportedVersion: number | null;
  detected: boolean;
  snapshotId?: string;
};

const importPage = async (page: FakePage) =>
  ok<Imported>(
    await h.run(userContext(tenant), { source: { kind: 'CONFLUENCE_PAGE', pageId: page.pageId } }),
  );
const refresh = (sourceId: string, mode: 'CHECK_ONLY' | 'CHECK_AND_IMPORT') =>
  h.run(userContext(tenant), { sourceId, mode }, 'refreshSource');

const syncRow = async (sourceId: string) =>
  (
    await h.tdb.postgres.sql<Record<string, unknown>>(
      `SELECT status, latest_known_version, last_check_via, latest_known_observed_via
         FROM public.source_sync_state WHERE source_id = $1`,
      [sourceId],
    )
  )[0];

beforeAll(async () => {
  h = await startSourceHarness();
  tenant = await h.provisionTenant('cloud-source-refresh');
}, 120_000);

afterAll(async () => {
  await h.stop();
});

describe('refreshSource', () => {
  it('records nothing new when the page has not changed', async () => {
    const source = await importPage(newPage());
    const result = ok<Refreshed>(await refresh(source.sourceId, 'CHECK_ONLY'));
    expect(result).toMatchObject({
      latestKnownVersion: 1,
      lastImportedVersion: 1,
      detected: false,
    });
    expect(result.snapshotId).toBeUndefined();
  });

  it('detects a newer version as the user, once, without importing it on a check', async () => {
    const page = newPage();
    const source = await importPage(page);
    publishV2(page);
    h.confluence.calls.length = 0;

    const result = ok<Refreshed>(await refresh(source.sourceId, 'CHECK_ONLY'));
    expect(result).toMatchObject({
      latestKnownVersion: 2,
      lastImportedVersion: 1,
      detected: true,
    });
    expect(h.confluence.calls).toEqual([
      { method: 'getPageVersionMetadata', pageId: page.pageId, as: 'USER' },
    ]);
    expect(await syncRow(source.sourceId)).toMatchObject({
      status: 'HEALTHY',
      latest_known_version: 2,
      last_check_via: 'MANUAL_REFRESH',
      latest_known_observed_via: 'MANUAL_REFRESH',
    });

    // A second check sees the same version: no second detection.
    const again = ok<Refreshed>(await refresh(source.sourceId, 'CHECK_ONLY'));
    expect(again.detected).toBe(false);
    const detected = await h.tdb.postgres.sql<{ envelope: { data: Record<string, unknown> } }>(
      `SELECT envelope FROM kernel.outbox_events WHERE tenant_id = $1 AND event_type = $2`,
      [tenant, SourceVersionDetected.type],
    );
    expect(detected.filter((row) => row.envelope.data['externalId'] === page.pageId)).toHaveLength(
      1,
    );
  });

  it('imports the newer version as a new snapshot, and diffs it against the first', async () => {
    const page = newPage();
    const first = await importPage(page);
    publishV2(page);

    const result = ok<Refreshed>(await refresh(first.sourceId, 'CHECK_AND_IMPORT'));
    expect(result).toMatchObject({ latestKnownVersion: 2, lastImportedVersion: 2, detected: true });
    expect(result.snapshotId).toBeDefined();
    expect(result.snapshotId).not.toBe(first.snapshotId);

    const diff = (await h.query(userContext(tenant), 'diffSourceSnapshots', {
      fromSnapshotId: first.snapshotId,
      toSnapshotId: result.snapshotId,
    })) as {
      advisory: boolean;
      fromVersion: number;
      toVersion: number;
      summary: Record<string, number>;
      entries: { kind: string; fromAnchor?: string; toAnchor?: string }[];
    };
    expect(diff).toMatchObject({ advisory: true, fromVersion: 1, toVersion: 2 });
    expect(diff.summary).toMatchObject({ ADDED: 1, REMOVED: 1, MODIFIED: 1 });
    const byKind = (kind: string) => diff.entries.filter((e) => e.kind === kind);
    expect(byKind('ADDED').map((e) => e.toAnchor)).toEqual(['id:SQ-9.9']);
    expect(byKind('REMOVED').map((e) => e.fromAnchor)).toEqual(['id:SQ-1.1']);
    expect(byKind('MODIFIED').map((e) => e.fromAnchor)).toEqual(['id:SQ-1.2']);
    expect(diff.entries).toHaveLength(3);
  });

  it('imports nothing on CHECK_AND_IMPORT when the latest version is already imported', async () => {
    const page = newPage();
    const first = await importPage(page);
    const result = ok<Refreshed>(await refresh(first.sourceId, 'CHECK_AND_IMPORT'));
    expect(result.snapshotId).toBeUndefined();
    expect(h.confluence.calls.at(-1)?.method).toBe('getPageVersionMetadata');
  });

  it('refuses a user who cannot read the page and leaves the sync state alone', async () => {
    const page = newPage();
    const source = await importPage(page);
    publishV2(page);
    h.confluence.failNext(page.pageId, new GatewayError('SOURCE_ACCESS_DENIED'));
    const outcome = await refresh(source.sourceId, 'CHECK_ONLY');
    expect(rejectionCode(outcome)).toBe('SOURCE_ACCESS_DENIED');
    expect(await syncRow(source.sourceId)).toMatchObject({
      status: 'HEALTHY',
      latest_known_version: 1,
    });
  });

  it('answers an unknown source as not found', async () => {
    const outcome = await refresh('src_01JZZZZZZZZZZZZZZZZZZZZZZZ', 'CHECK_ONLY');
    expect(rejectionCode(outcome)).toBe('NOT_FOUND');
  });

  it('refuses a user without source.refresh', async () => {
    const source = await importPage(newPage());
    h.authz.deny('source.refresh');
    try {
      const outcome = await refresh(source.sourceId, 'CHECK_ONLY');
      expect(outcome.ok).toBe(false);
    } finally {
      h.authz.allow('source.refresh');
    }
  });
});

describe('diffSourceSnapshots', () => {
  it('refuses snapshots of different sources with a sentence-able reason', async () => {
    const a = await importPage(newPage());
    const b = await importPage(newPage());
    await expect(
      h.query(userContext(tenant), 'diffSourceSnapshots', {
        fromSnapshotId: a.snapshotId,
        toSnapshotId: b.snapshotId,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('shows no changes between a snapshot and itself', async () => {
    const a = await importPage(newPage());
    const diff = (await h.query(userContext(tenant), 'diffSourceSnapshots', {
      fromSnapshotId: a.snapshotId,
      toSnapshotId: a.snapshotId,
    })) as { entries: unknown[]; summary: Record<string, number> };
    expect(diff.entries).toEqual([]);
    expect(diff.summary['UNCHANGED']).toBeGreaterThan(0);
  });
});
