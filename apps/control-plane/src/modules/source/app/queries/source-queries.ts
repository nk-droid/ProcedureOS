import { decodeJsonBody } from '@procedureos/atlassian-gateway';
import {
  DiffSourceSnapshotsParams,
  DiffSourceSnapshotsResult,
  GetSourceClausesParams,
  GetSourceParams,
  GetSourceResult,
  GetSourceSnapshotParams,
  GetSourceSnapshotResult,
  ListSourcesParams,
  ResolveSpanInput,
  ResolveSpanResult,
  SOURCE_FIELD_ERROR_CODES,
  SourceBlockModel,
  SourceClauseItem,
  SourceSummary,
  sha256Of,
} from '@procedureos/contracts';
import type {
  ClauseSpan,
  Instant,
  SnpId,
  SourceBlock,
  TenantId,
  Tx,
  ResolveSpanResult as SpanResult,
} from '@procedureos/contracts';
import { DomainRejection, KernelError, defineQuery, fieldError } from '@procedureos/kernel';
import type { QueryContext, ResolvedResource } from '@procedureos/kernel';
import {
  findClause,
  findSnapshot,
  findSource,
  findSyncState,
  findSyncStates,
  listClauses,
  listSnapshotsOf,
  listSources,
} from '../../infra/source-repository.js';
import { diffClauses } from '../../domain/match/diff.js';
import type { ClauseRow, SnapshotRow, SourceRow } from '../../infra/source-repository.js';
import type { SnapshotBlobStore } from '../../ports/snapshot-blob.port.js';
import type { ViewerAccessService } from '../viewer-access.js';
import {
  clauseRef,
  clauseView,
  restricted,
  snapshotSummary,
  snapshotView,
  sourceSummary,
  syncView,
} from './views.js';

/**
 * Source read queries (S04 design §4.2, T04-009): `procedure.read`, users and agents. Page content
 * (titles, heading paths, clause and block text) goes only to a viewer the viewer re-check admits
 * (S04-DR-131); others get `{ id, restricted: true }`, and `listSources` leaves such sources out so
 * it reveals neither titles nor counts. Text is plain `SOURCE_VERBATIM` text, never ADF or XHTML.
 */
export type SourceQueryDeps = {
  readonly viewer: Pick<ViewerAccessService, 'canRead'>;
  /** The blob store over the query's transaction, for `includeBlocks`. */
  readonly blobs: (tx: Tx) => SnapshotBlobStore;
};

const SNAPSHOTS_SHOWN = 50;

/**
 * What a source read is authorized against (S03-DR-051): no procedure in particular, so only a
 * tenant-wide `procedure.read` grant admits it, as for the procedure catalog (`listProcedures`).
 * The viewer re-check then decides each source (S04-DR-131).
 */
const SOURCE_REGISTER_ID = 'catalog';

function sourceRegister(loadedAt: Instant): ResolvedResource {
  return {
    ref: { kind: 'PROCEDURE', id: SOURCE_REGISTER_ID },
    facts: {
      kind: 'PROCEDURE',
      procedureId: SOURCE_REGISTER_ID,
      ownerAccountIds: [],
      loadedAt,
      loadedBy: 'source',
    },
  };
}

function readable(
  ctx: QueryContext,
  viewer: SourceQueryDeps['viewer'],
  source: SourceRow,
): Promise<boolean> {
  if (source.source_type !== 'CONFLUENCE_PAGE') return Promise.resolve(false);
  return viewer.canRead(ctx.trusted, source.external_id, ctx.now);
}

async function sourceOf(tx: Tx, tenantId: TenantId, sourceId: string): Promise<SourceRow> {
  const source = await findSource(tx, tenantId, sourceId);
  if (source === null) throw new DomainRejection('NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
  return source;
}

async function snapshotOf(tx: Tx, tenantId: TenantId, snapshotId: string): Promise<SnapshotRow> {
  const snapshot = await findSnapshot(tx, tenantId, snapshotId);
  if (snapshot === null) throw new DomainRejection('NOT_FOUND', { reason: 'SNAPSHOT_NOT_FOUND' });
  return snapshot;
}

export function listSourcesQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'listSources',
    params: ListSourcesParams,
    kind: 'LIST',
    result: SourceSummary,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => [item.sourceId],

    async handler(ctx, params, page) {
      const tenantId = ctx.trusted.tenantId;
      const items: SourceSummary[] = [];
      let after = typeof page.after?.[0] === 'string' ? page.after[0] : undefined;
      // Sources the viewer cannot read are skipped; keep reading until the page is full.
      for (;;) {
        const rows = await listSources(ctx.tx, tenantId, {
          ...params,
          afterId: after,
          limit: page.fetch,
        });
        const syncs = new Map(
          (
            await findSyncStates(
              ctx.tx,
              tenantId,
              rows.map((row) => row.id),
            )
          ).map((row) => [row.source_id, row]),
        );
        for (const row of rows) {
          if (await readable(ctx, deps.viewer, row)) {
            items.push(sourceSummary(row, syncs.get(row.id) ?? null));
            if (items.length === page.fetch) return items;
          }
        }
        const last = rows.at(-1);
        if (rows.length < page.fetch || last === undefined) return items;
        after = last.id;
      }
    },
  });
}

export function getSourceQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'getSource',
    params: GetSourceParams,
    kind: 'GET',
    result: GetSourceResult,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),

    async handler(ctx, { sourceId }) {
      const tenantId = ctx.trusted.tenantId;
      const source = await sourceOf(ctx.tx, tenantId, sourceId);
      if (!(await readable(ctx, deps.viewer, source))) return restricted(source.id);
      const sync = await findSyncState(ctx.tx, tenantId, source.id);
      const snapshots = await listSnapshotsOf(ctx.tx, tenantId, source.id, SNAPSHOTS_SHOWN);
      return {
        ...sourceSummary(source, sync),
        sync: sync === null ? null : syncView(sync, source, ctx.now),
        snapshots: snapshots.map(snapshotSummary),
      };
    },
  });
}

/** The stored normalized blocks, or `undefined` when the body is no longer stored (R2 purge). */
async function blocksOf(
  tx: Tx,
  blobs: SourceQueryDeps['blobs'],
  tenantId: TenantId,
  snapshot: SnapshotRow,
): Promise<readonly SourceBlock[] | undefined> {
  if (snapshot.normalized_object_key === null) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = await blobs(tx).get({
      tenantId,
      sourceId: snapshot.source_id,
      kind: 'norm',
      sha256: snapshot.content_hash,
    });
  } catch (error) {
    if (error instanceof KernelError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
  const decoded = decodeJsonBody(bytes);
  const model = decoded.ok ? SourceBlockModel.safeParse(decoded.value) : undefined;
  if (model?.success !== true) {
    throw new KernelError('INTERNAL_ERROR', 'stored block model does not parse');
  }
  return model.data.blocks;
}

export function getSourceSnapshotQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'getSourceSnapshot',
    params: GetSourceSnapshotParams,
    kind: 'GET',
    result: GetSourceSnapshotResult,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),

    async handler(ctx, { snapshotId, includeBlocks }) {
      const tenantId = ctx.trusted.tenantId;
      const snapshot = await snapshotOf(ctx.tx, tenantId, snapshotId);
      const source = await sourceOf(ctx.tx, tenantId, snapshot.source_id);
      if (!(await readable(ctx, deps.viewer, source))) return restricted(snapshot.id);
      const blocks =
        includeBlocks === true ? await blocksOf(ctx.tx, deps.blobs, tenantId, snapshot) : undefined;
      return snapshotView(snapshot, blocks);
    },
  });
}

export function getSourceClausesQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'getSourceClauses',
    params: GetSourceClausesParams,
    kind: 'LIST',
    result: SourceClauseItem,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),
    sort: { keys: [], direction: 'asc' },
    cursorKey: (item) => ['seq' in item ? item.seq : 0],

    async handler(ctx, { snapshotId, anchors, lineageKeys }, page) {
      const tenantId = ctx.trusted.tenantId;
      const snapshot = await snapshotOf(ctx.tx, tenantId, snapshotId);
      const source = await sourceOf(ctx.tx, tenantId, snapshot.source_id);
      // One restricted item for the whole snapshot: no clause count leaks.
      if (!(await readable(ctx, deps.viewer, source))) return [restricted(snapshot.id)];
      const after = page.after?.[0];
      const rows = await listClauses(ctx.tx, tenantId, snapshot.id, {
        anchors,
        lineageKeys,
        afterSeq: typeof after === 'number' ? after : undefined,
        limit: page.fetch,
      });
      return rows.map(clauseView);
    },
  });
}

const DIFF_PAGE = 500;

/** Every clause of a snapshot, in order. */
async function allClauses(tx: Tx, tenantId: TenantId, snapshotId: string): Promise<ClauseRow[]> {
  const rows: ClauseRow[] = [];
  for (;;) {
    const page = await listClauses(tx, tenantId, snapshotId, {
      afterSeq: rows.at(-1)?.seq,
      limit: DIFF_PAGE,
    });
    rows.push(...page);
    if (page.length < DIFF_PAGE) return rows;
  }
}

/**
 * `diffSourceSnapshots` (S04 design §4.2, T04-016): the advisory clause-level diff between two
 * snapshots of one source, computed from the stored clauses (`diffClauses`). Both snapshots must
 * belong to the same source, else `VALIDATION_FAILED`; a viewer who cannot read the page gets a
 * restricted item. Entries carry anchors and IDs, never clause text.
 */
export function diffSourceSnapshotsQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'diffSourceSnapshots',
    params: DiffSourceSnapshotsParams,
    kind: 'GET',
    result: DiffSourceSnapshotsResult,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),

    async handler(ctx, { fromSnapshotId, toSnapshotId }) {
      const tenantId = ctx.trusted.tenantId;
      const from = await snapshotOf(ctx.tx, tenantId, fromSnapshotId);
      const to = await snapshotOf(ctx.tx, tenantId, toSnapshotId);
      if (from.source_id !== to.source_id) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [
            fieldError(['params', 'toSnapshotId'], SOURCE_FIELD_ERROR_CODES.SNAPSHOTS_DIFFER),
          ],
          reason: 'SNAPSHOTS_OF_DIFFERENT_SOURCES',
        });
      }
      const source = await sourceOf(ctx.tx, tenantId, to.source_id);
      if (!(await readable(ctx, deps.viewer, source))) return restricted(to.id);
      const asDiff = (row: ClauseRow) => ({
        id: row.id,
        seq: row.seq,
        anchor: row.anchor,
        lineageKey: row.lineage_key,
        headingPath: row.heading_path,
        text: row.text ?? '',
        contentHash: row.content_hash,
        looseHash: row.loose_hash,
      });
      const { summary, entries } = diffClauses(
        (await allClauses(ctx.tx, tenantId, from.id)).map(asDiff),
        (await allClauses(ctx.tx, tenantId, to.id)).map(asDiff),
      );
      return {
        advisory: true as const,
        fromSnapshotId: from.id as SnpId,
        toSnapshotId: to.id as SnpId,
        fromVersion: from.source_version,
        toVersion: to.source_version,
        summary,
        entries: [...entries],
      };
    },
  });
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Splits a code point in two: a span may not start or end inside a surrogate pair. */
function splitsPair(text: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < text.length &&
    isHighSurrogate(text.charCodeAt(offset - 1)) &&
    isLowSurrogate(text.charCodeAt(offset))
  );
}

/** The parts of the clause's block spans that `[start, end)` of the clause text covers. */
export function blockSpansOf(
  spans: readonly ClauseSpan[],
  start: number,
  end: number,
): ClauseSpan[] {
  return spans.flatMap((span) => {
    const length = span.charEnd - span.charStart;
    const from = Math.max(start, span.clauseOffset);
    const to = Math.min(end, span.clauseOffset + length);
    if (from >= to) return [];
    return [
      {
        blockId: span.blockId,
        charStart: span.charStart + (from - span.clauseOffset),
        charEnd: span.charStart + (to - span.clauseOffset),
        clauseOffset: from,
      },
    ];
  });
}

/**
 * The exact text of `[charStart, charEnd)` of a clause with its `quoteHash` and block positions
 * (S04-AC-010). Out of range, inside a surrogate pair, or covering only the line breaks between
 * blocks: `VALIDATION_FAILED` / `SPAN_OUT_OF_RANGE`. Access is checked first, so a restricted
 * viewer learns nothing about the clause's length.
 */
export function resolveClauseSpan(row: ClauseRow, charStart: number, charEnd: number): SpanResult {
  const text = row.text ?? '';
  const outOfRange = () =>
    new DomainRejection('VALIDATION_FAILED', {
      fieldErrors: [fieldError(['params', 'charEnd'], SOURCE_FIELD_ERROR_CODES.SPAN_OUT_OF_RANGE)],
      reason: 'SPAN_OUT_OF_RANGE',
    });
  if (charEnd > text.length || splitsPair(text, charStart) || splitsPair(text, charEnd)) {
    throw outOfRange();
  }
  const blockSpans = blockSpansOf(clauseRef(row).spans, charStart, charEnd);
  const [first, ...rest] = blockSpans;
  if (first === undefined) throw outOfRange();
  const quote = text.slice(charStart, charEnd);
  return {
    origin: 'SOURCE_VERBATIM',
    text: quote,
    quoteHash: sha256Of(quote),
    blockSpans: [first, ...rest],
  };
}

export function resolveSpanQuery(deps: SourceQueryDeps) {
  return defineQuery({
    name: 'resolveSpan',
    params: ResolveSpanInput,
    kind: 'GET',
    result: ResolveSpanResult,
    permission: 'procedure.read',
    resource: (_tx, _params, ctx) => Promise.resolve(sourceRegister(ctx.receivedAt)),

    async handler(ctx, { clauseId, charStart, charEnd }) {
      const tenantId = ctx.trusted.tenantId;
      const clause = await findClause(ctx.tx, tenantId, clauseId);
      if (clause === null) throw new DomainRejection('NOT_FOUND', { reason: 'CLAUSE_NOT_FOUND' });
      const source = await sourceOf(ctx.tx, tenantId, clause.source_id);
      if (!(await readable(ctx, deps.viewer, source))) return restricted(clause.id);
      return resolveClauseSpan(clause, charStart, charEnd);
    },
  });
}

/** Every source query, for registration. */
export function sourceQueries(deps: SourceQueryDeps) {
  return [
    listSourcesQuery(deps),
    getSourceQuery(deps),
    getSourceSnapshotQuery(deps),
    getSourceClausesQuery(deps),
    resolveSpanQuery(deps),
    diffSourceSnapshotsQuery(deps),
  ] as const;
}
