import {
  ImportSourceInput,
  ImportSourceResult,
  SOURCE_CHECK_INTERVAL_SECONDS,
  SOURCE_FIELD_ERROR_CODES,
  SnapshotWarning,
  SourceImported,
  SourceVersionDetected,
  zSha256,
  zSnpId,
  zSrcId,
} from '@procedureos/contracts';
import type {
  Instant,
  SnpId,
  SrcId,
  TenantId,
  Tx,
  ImportSourceResult as Result,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerContext, HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { parseConfluenceUrl, siteHostOf } from '../../domain/import/confluence-url.js';
import { NORMALIZER_VERSION } from '../../domain/normalize/version.js';
import { newLineageKey } from '../../domain/segment/anchors.js';
import { compileClauseIdPattern } from '../../domain/segment/clause-id.js';
import type { ClauseIdMatcher } from '../../domain/segment/clause-id.js';
import { SEGMENTER_VERSION } from '../../domain/segment/segmenter.js';
import {
  SOURCE_AGGREGATE,
  advanceKnownVersion,
  findSnapshotByVersion,
  findSourceByExternalId,
  findSyncState,
  insertClauses,
  insertSnapshot,
  insertSourceIfAbsent,
  insertSyncState,
  latestSnapshotBefore,
  updateSourceAfterImport,
} from '../../infra/source-repository.js';
import type { SnapshotRow, SourceRow } from '../../infra/source-repository.js';
import type {
  ConfluencePageContent,
  ConfluenceSourcePort,
} from '../../ports/confluence-source.port.js';
import type { SnapshotBlobStore } from '../../ports/snapshot-blob.port.js';
import { buildSnapshot } from '../snapshot-builder.js';
import type { BuiltSnapshot } from '../snapshot-builder.js';
import { viaGateway } from '../source-errors.js';

/**
 * Until the lineage matcher (T04-015) every clause starts a lineage (`assignNewLineage`); the
 * version names that rule so later re-matching can tell the snapshots apart.
 */
export const MATCHER_VERSION = 'match@0.0.0';

export const SOURCE_IMPORTED_AUDIT_ACTION = 'source.imported';

/** The module audit row of an import: IDs and hashes only (S04 design §6). */
export const SourceImportedAuditPayload = z.strictObject({
  sourceId: zSrcId,
  snapshotId: zSnpId,
  sourceVersion: z.number().int().min(1),
  contentHash: zSha256,
});

/**
 * The `COMMAND` audit payload: the selector's kind and page ID, never the URL (its title slug is
 * CONFIDENTIAL), and the version the caller expected.
 */
const ImportSourceCommandAudit = z.object({
  source: z.object({ kind: z.string(), pageId: z.string().optional() }),
  expectedVersion: z.number().int().optional(),
  procedureId: z.string().optional(),
});

/** The tenant's Confluence site, for the URL host check (S04-DR-002). */
export type SourceSiteDirectory = {
  siteUrl(tx: Tx, tenantId: TenantId): Promise<string | null>;
};

export type ImportSourceDeps = {
  readonly confluence: Pick<ConfluenceSourcePort, 'getPageForImport'>;
  /** The blob store over the command's transaction. */
  readonly blobs: (tx: Tx) => SnapshotBlobStore;
  readonly sites: SourceSiteDirectory;
  readonly payloads: AuditPayloadRegistry;
};

const reject = (
  code: ConstructorParameters<typeof DomainRejection>[0],
  path: readonly PropertyKey[],
  fieldCode: (typeof SOURCE_FIELD_ERROR_CODES)[keyof typeof SOURCE_FIELD_ERROR_CODES],
  reason: string,
): never => {
  throw new DomainRejection(code, { fieldErrors: [fieldError(path, fieldCode)], reason });
};

function registerPayloadOnce(payloads: AuditPayloadRegistry): void {
  const known = payloads
    .entries()
    .some(([key]) => key.startsWith(`${SOURCE_IMPORTED_AUDIT_ACTION}@`));
  if (!known) payloads.register(SOURCE_IMPORTED_AUDIT_ACTION, SourceImportedAuditPayload);
}

async function pageIdOf(
  ctx: HandlerContext,
  source: ImportSourceInput['source'],
  sites: SourceSiteDirectory,
): Promise<string> {
  switch (source.kind) {
    case 'CONFLUENCE_PAGE':
      return source.pageId;
    case 'CONFLUENCE_URL': {
      const siteUrl = await sites.siteUrl(ctx.tx, ctx.trusted.tenantId);
      const parsed = parseConfluenceUrl(source.url, siteHostOf(siteUrl));
      if (parsed.ok) return parsed.pageId;
      return reject('VALIDATION_FAILED', ['payload', 'source', 'url'], parsed.code, parsed.code);
    }
    case 'UPLOAD':
    case 'CONNECTOR':
      // R2 (uploads) and R3 (connectors): part of the contract, refused by an R1 server.
      throw new DomainRejection('VALIDATION_FAILED', {
        fieldErrors: [fieldError(['payload', 'source', 'kind'], 'INVALID_ENUM')],
        reason: `SOURCE_KIND_UNSUPPORTED:${source.kind}`,
      });
  }
}

function matcherFor(pattern: string | undefined | null): ClauseIdMatcher {
  const compiled = compileClauseIdPattern(pattern ?? undefined);
  if (compiled.ok) return compiled.matcher;
  return reject(
    'VALIDATION_FAILED',
    ['payload', 'clauseIdPattern'],
    SOURCE_FIELD_ERROR_CODES.CLAUSE_PATTERN_INVALID,
    'CLAUSE_PATTERN_INVALID',
  );
}

function checkPage(page: ConfluencePageContent, expectedVersion: number | undefined): void {
  if (expectedVersion !== undefined && page.version !== expectedVersion) {
    reject(
      'PRECONDITION_FAILED',
      ['payload', 'expectedVersion'],
      SOURCE_FIELD_ERROR_CODES.SOURCE_VERSION_CHANGED,
      'SOURCE_VERSION_CHANGED',
    );
  }
  if (page.status !== 'CURRENT' && page.status !== 'ARCHIVED') {
    reject(
      'VALIDATION_FAILED',
      ['payload', 'source'],
      SOURCE_FIELD_ERROR_CODES.SOURCE_NOT_PUBLISHED,
      `SOURCE_NOT_PUBLISHED:${page.status}`,
    );
  }
}

function build(page: ConfluencePageContent, matcher: ClauseIdMatcher): BuiltSnapshot {
  const built = buildSnapshot(page, matcher);
  if (built.ok) return built.snapshot;
  const { failure } = built;
  throw new DomainRejection(failure.code, {
    fieldErrors:
      failure.fieldError === undefined
        ? []
        : [fieldError(['payload', 'source'], failure.fieldError)],
    reason: failure.reason,
  });
}

function warningsOf(row: SnapshotRow): SnapshotWarning[] {
  const parsed = z.array(SnapshotWarning).max(500).safeParse(row.warnings);
  return parsed.success ? parsed.data : [];
}

function alreadyImported(row: SnapshotRow): HandlerResult<Result> {
  return {
    result: {
      sourceId: row.source_id as SrcId,
      snapshotId: row.id as SnpId,
      sourceVersion: row.source_version,
      alreadyImported: true,
      contentHash: zSha256.parse(row.content_hash),
      clauseCount: row.clause_count,
      warnings: warningsOf(row),
    },
    revisions: {},
  };
}

/** The invoking user's account ID; the command admits users only. */
function accountIdOf(ctx: HandlerContext): string {
  const { principal } = ctx.trusted;
  if (principal.type !== 'USER') {
    throw new KernelInvariantError('source.not_a_user', 'a USER-only command ran for another type');
  }
  return principal.accountId;
}

const addSeconds = (instant: Instant, seconds: number): string =>
  new Date(Date.parse(instant) + seconds * 1000).toISOString();

/** The page's web URL: the gateway's, else the site URL and the page's web path. */
function webUrlOf(page: ConfluencePageContent, siteUrl: string | null): string | null {
  const url =
    page.webUrl ?? (siteUrl === null ? null : `${siteUrl.replace(/\/+$/, '')}/wiki${page.webPath}`);
  return url !== null && url.startsWith('https://') && url.length <= 2048 ? url : null;
}

type Imported = {
  readonly source: SourceRow | null;
  readonly sourceId: string;
  readonly snapshotId: string;
  readonly page: ConfluencePageContent;
  readonly snapshot: BuiltSnapshot;
  readonly siteUrl: string | null;
};

/** Writes the snapshot, its clauses and blobs (S04 design §5.4 tx); the source is locked. */
async function writeSnapshot(
  ctx: HandlerContext,
  deps: ImportSourceDeps,
  { sourceId, snapshotId, page, snapshot, siteUrl }: Imported,
): Promise<string | null> {
  const tenantId = ctx.trusted.tenantId;
  const store = deps.blobs(ctx.tx);
  const rawKey = await store.putIfAbsent(
    { tenantId, sourceId, kind: 'raw', sha256: snapshot.rawHash },
    page.body,
  );
  const normKey = await store.putIfAbsent(
    { tenantId, sourceId, kind: 'norm', sha256: snapshot.contentHash },
    snapshot.normalizedBytes,
  );
  const predecessor = await latestSnapshotBefore(ctx.tx, tenantId, sourceId, page.version);
  await insertSnapshot(ctx.tx, {
    id: snapshotId,
    tenant_id: tenantId,
    source_id: sourceId,
    source_version: page.version,
    edited_at: page.editedAt,
    edited_by_account_id: page.editedByAccountId ?? null,
    page_created_at: page.createdAt ?? null,
    page_created_by_account_id: page.createdByAccountId ?? null,
    title: page.title.slice(0, 1000),
    url: webUrlOf(page, siteUrl),
    retrieved_at: page.retrievedAt,
    retrieved_by_account_id: accountIdOf(ctx),
    access_context: page.accessContext,
    body_format: page.representation,
    storage_mode: 'FULL_SNAPSHOT',
    raw_object_key: rawKey,
    raw_hash: snapshot.rawHash,
    normalized_object_key: normKey,
    content_hash: snapshot.contentHash,
    normalizer_version: NORMALIZER_VERSION,
    segmenter_version: SEGMENTER_VERSION,
    matcher_version: MATCHER_VERSION,
    predecessor_snapshot_id: predecessor,
    size_bytes: page.body.byteLength,
    block_count: snapshot.model.blocks.length,
    clause_count: snapshot.clauses.length,
    warnings: JSON.stringify(snapshot.warnings),
    data_origin: 'LIVE',
  });
  await insertClauses(
    ctx.tx,
    snapshot.clauses.map((clause) => ({
      id: ctx.ids.nextAt('cls', ctx.now),
      tenant_id: tenantId,
      snapshot_id: snapshotId,
      source_id: sourceId,
      seq: clause.seq,
      anchor: clause.anchor,
      lineage_key: newLineageKey(clause.anchor, page.version),
      explicit_clause_id: clause.explicitClauseId ?? null,
      heading_path: [...clause.headingPath],
      ordinal: clause.ordinal,
      structure_kind: clause.structureKind,
      block_ids: [...clause.blockIds],
      spans: JSON.stringify(clause.spans),
      text: clause.text,
      text_length: clause.textLength,
      content_hash: clause.contentHash,
      loose_hash: clause.looseHash,
      operative_hint: clause.operativeHint,
    })),
  );
  return predecessor;
}

/** Records the version on the sync row: a first import creates it; a newer one is a detection. */
async function recordSync(
  ctx: HandlerContext,
  source: SourceRow | null,
  aggregate: { readonly id: string; readonly revision: number },
  page: ConfluencePageContent,
): Promise<void> {
  const sourceId = aggregate.id;
  const tenantId = ctx.trusted.tenantId;
  const existing = await findSyncState(ctx.tx, tenantId, sourceId);
  if (existing === null) {
    await insertSyncState(ctx.tx, {
      source_id: sourceId,
      tenant_id: tenantId,
      latest_known_version: page.version,
      latest_known_edited_at: page.editedAt,
      latest_known_detected_at: ctx.now,
      latest_known_observed_via: 'IMPORT',
      last_check_at: ctx.now,
      last_check_via: 'IMPORT',
      last_successful_check_at: ctx.now,
      next_check_at: addSeconds(ctx.now, SOURCE_CHECK_INTERVAL_SECONDS.default),
      check_interval_seconds: SOURCE_CHECK_INTERVAL_SECONDS.default,
    });
    return;
  }
  const won = await advanceKnownVersion(ctx.tx, tenantId, {
    sourceId,
    version: page.version,
    editedAt: page.editedAt,
    now: ctx.now,
  });
  if (won === null) return;
  ctx.emit({
    eventType: SourceVersionDetected.type,
    schemaVersion: SourceVersionDetected.schemaVersion,
    aggregate: { type: SOURCE_AGGREGATE, ...aggregate },
    data: {
      sourceId,
      sourceType: 'CONFLUENCE_PAGE',
      externalId: page.pageId,
      priorVersion: won.priorVersion,
      newVersion: page.version,
      skippedVersions: Math.max(0, page.version - won.priorVersion - 1),
      lastImportedVersion: source?.latest_imported_version ?? null,
      editedAt: page.editedAt,
      detectedAt: ctx.now,
      observedVia: 'IMPORT',
      ...(page.minorEdit === undefined ? {} : { minorEdit: page.minorEdit }),
    },
  });
}

/**
 * `importSource` (S04 design §4.1, §5.4; T04-008): imports a published Confluence page as the
 * invoking user. Users only (agents and the app are refused and audited at S5, S04-AC-004);
 * `source.import`. The page is fetched with the user's own access, so a page they cannot read is
 * `SOURCE_ACCESS_DENIED` with nothing of it kept (S04-AC-005). A version already imported with
 * this normalizer returns its snapshot with `alreadyImported` and writes nothing (S04-AC-002);
 * concurrent imports of one page serialize on the source row and the loser returns the winner's
 * snapshot. Otherwise one transaction writes the blobs, snapshot, clauses, sync state and source,
 * a `TRANSITION` audit row and `SourceImported` (IDs and hashes only, never title or text).
 */
export function importSourceCommand(deps: ImportSourceDeps) {
  registerPayloadOnce(deps.payloads);
  return defineCommand({
    name: 'importSource',
    payload: ImportSourceInput,
    result: ImportSourceResult,
    permission: 'source.import',
    allowedPrincipals: ['USER'],
    // The fetch runs inside the transaction (assignRole's directory lookup does too).
    timeoutMs: 30_000,
    auditPayload: ImportSourceCommandAudit,

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const tenantId = ctx.trusted.tenantId;
      const pageId = await pageIdOf(ctx, payload.source, deps.sites);
      const override = payload.clauseIdPattern;
      if (override !== undefined) matcherFor(override);

      const page = await viaGateway(() =>
        deps.confluence.getPageForImport(ctx.trusted, 'USER', pageId, { representation: 'ADF' }),
      );
      checkPage(page, payload.expectedVersion);

      const known = await findSourceByExternalId(ctx.tx, tenantId, 'CONFLUENCE_PAGE', page.pageId);
      if (known !== null) {
        const existing = await findSnapshotByVersion(
          ctx.tx,
          tenantId,
          known.id,
          page.version,
          NORMALIZER_VERSION,
        );
        if (existing !== null) return alreadyImported(existing);
      }
      const snapshot = build(page, matcherFor(override ?? known?.clause_id_pattern));
      const siteUrl = await deps.sites.siteUrl(ctx.tx, tenantId);
      const snapshotId = ctx.ids.nextAt('snp', ctx.now);

      // The source row, created with this snapshot as current (the pointer's FK is deferred) or
      // locked; a concurrent first import makes the insert a no-op and this one waits for it.
      const created =
        known === null &&
        (await insertSourceIfAbsent(ctx.tx, {
          id: ctx.ids.nextAt('src', ctx.now),
          tenant_id: tenantId,
          source_type: 'CONFLUENCE_PAGE',
          external_id: page.pageId,
          confluence_space_id: page.spaceId,
          url: webUrlOf(page, siteUrl),
          title: page.title.slice(0, 1000),
          current_snapshot_id: snapshotId,
          latest_imported_version: page.version,
          clause_id_pattern: override ?? null,
          data_origin: 'LIVE',
          created_by_account_id: accountIdOf(ctx),
          created_at: ctx.now,
          updated_at: ctx.now,
        }));
      const source = await findSourceByExternalId(ctx.tx, tenantId, 'CONFLUENCE_PAGE', page.pageId);
      if (source === null) throw new DomainRejection('NOT_FOUND', { reason: 'SOURCE_VANISHED' });
      const locked = await ctx.lock(SOURCE_AGGREGATE, source.id);
      if (!created) {
        const raced = await findSnapshotByVersion(
          ctx.tx,
          tenantId,
          source.id,
          page.version,
          NORMALIZER_VERSION,
        );
        if (raced !== null) return alreadyImported(raced);
      }

      const imported: Imported = {
        source: created ? null : source,
        sourceId: source.id,
        snapshotId,
        page,
        snapshot,
        siteUrl,
      };
      const predecessor = await writeSnapshot(ctx, deps, imported);
      const revision = created ? locked.revision : locked.revision + 1;
      await recordSync(ctx, imported.source, { id: source.id, revision }, page);
      if (!created) {
        const latest = source.latest_imported_version;
        await updateSourceAfterImport(ctx.tx, tenantId, {
          id: source.id,
          revision,
          now: ctx.now,
          title: page.title.slice(0, 1000),
          url: webUrlOf(page, siteUrl),
          spaceId: page.spaceId,
          ...(latest === null || page.version >= latest
            ? { current: { snapshotId, version: page.version } }
            : {}),
          ...(override === undefined ? {} : { clauseIdPattern: override }),
        });
      }

      ctx.emit({
        eventType: SourceImported.type,
        schemaVersion: SourceImported.schemaVersion,
        aggregate: { type: SOURCE_AGGREGATE, id: source.id, revision },
        data: {
          sourceId: source.id,
          snapshotId,
          sourceVersion: page.version,
          sourceType: 'CONFLUENCE_PAGE',
          contentHash: snapshot.contentHash,
          clauseCount: snapshot.clauses.length,
          normalizerVersion: NORMALIZER_VERSION,
          segmenterVersion: SEGMENTER_VERSION,
          ...(predecessor === null ? {} : { predecessorSnapshotId: predecessor }),
          ...(payload.procedureId === undefined ? {} : { procedureId: payload.procedureId }),
        },
      });
      ctx.audit({
        kind: 'TRANSITION',
        action: SOURCE_IMPORTED_AUDIT_ACTION,
        aggregate: { type: SOURCE_AGGREGATE, id: source.id, revision },
        before: created ? null : { state: source.status, revision: locked.revision },
        after: { state: source.status, revision, hash: snapshot.contentHash },
        payload: {
          sourceId: source.id,
          snapshotId,
          sourceVersion: page.version,
          contentHash: snapshot.contentHash,
        },
      });
      return {
        result: {
          sourceId: source.id as SrcId,
          snapshotId: snapshotId,
          sourceVersion: page.version,
          alreadyImported: false,
          contentHash: snapshot.contentHash,
          clauseCount: snapshot.clauses.length,
          warnings: [...snapshot.warnings],
        },
        revisions: { [`${SOURCE_AGGREGATE}:${source.id}`]: revision },
      };
    },
  });
}
