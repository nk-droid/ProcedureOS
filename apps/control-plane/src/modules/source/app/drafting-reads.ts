import type { OperativeHint, SourceDiffEntry, TenantId, Tx } from '@procedureos/contracts';
import { diffClauses } from '../domain/match/diff.js';
import { normalizeBody } from '../domain/normalize/block-model.js';
import { compileClauseIdPattern } from '../domain/segment/clause-id.js';
import { segment } from '../domain/segment/segmenter.js';
import {
  findSource,
  findSnapshot,
  latestSnapshotBefore,
  listClauses,
  listSnapshotsOf,
} from '../infra/source-repository.js';
import type { ClauseRow } from '../infra/source-repository.js';

/*
 * In-process reads for the drafter (S07 design §2.1; S04 design §4.4). Unlike `readClauseRefs`
 * these return clause text: the drafter's command re-checked that the requesting user can view the
 * page (S04-DR-131) before it queued the run, and the run reads the snapshot it was given, once.
 * Nothing here logs or returns text anywhere else.
 */

/** One stored clause with its text. CONFIDENTIAL: `text` and `headingPath`. */
export type SnapshotClauseText = {
  readonly clauseId: string;
  readonly seq: number;
  readonly anchor: string;
  /** The clause ID written in the source, e.g. `SQ-3.1`. */
  readonly label: string | null;
  readonly headingPath: readonly string[];
  readonly text: string;
  readonly operative: OperativeHint;
  readonly lineageKey: string;
  readonly contentHash: string;
  readonly looseHash: string;
};

export type SnapshotHead = {
  readonly snapshotId: string;
  readonly sourceId: string;
  readonly sourceVersion: number;
};

const PAGE = 500;

/** The page a source reads, for the viewer re-check; `null` when the source does not exist. */
export async function readSourcePage(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
): Promise<{
  readonly sourceId: string;
  readonly pageId: string;
  readonly confluence: boolean;
} | null> {
  const source = await findSource(tx, tenantId, sourceId);
  if (source === null) return null;
  return {
    sourceId: source.id,
    pageId: source.external_id,
    confluence: source.source_type === 'CONFLUENCE_PAGE',
  };
}

function asText(row: ClauseRow): SnapshotClauseText {
  return {
    clauseId: row.id,
    seq: row.seq,
    anchor: row.anchor,
    label: row.explicit_clause_id,
    headingPath: row.heading_path,
    text: row.text ?? '',
    operative: row.operative_hint,
    lineageKey: row.lineage_key,
    contentHash: row.content_hash,
    looseHash: row.loose_hash,
  };
}

export async function readSnapshotHead(
  tx: Tx,
  tenantId: TenantId,
  snapshotId: string,
): Promise<SnapshotHead | null> {
  const row = await findSnapshot(tx, tenantId, snapshotId);
  if (row === null) return null;
  return { snapshotId: row.id, sourceId: row.source_id, sourceVersion: row.source_version };
}

/** The newest snapshot of a source; `null` when it has none. */
export async function readLatestSnapshot(
  tx: Tx,
  tenantId: TenantId,
  sourceId: string,
): Promise<SnapshotHead | null> {
  const [row] = await listSnapshotsOf(tx, tenantId, sourceId, 1);
  if (row === undefined) return null;
  return { snapshotId: row.id, sourceId: row.source_id, sourceVersion: row.source_version };
}

/** The newest snapshot of an older page version than `snapshot`'s. */
export async function readPreviousSnapshot(
  tx: Tx,
  tenantId: TenantId,
  snapshot: SnapshotHead,
): Promise<string | null> {
  return latestSnapshotBefore(tx, tenantId, snapshot.sourceId, snapshot.sourceVersion);
}

/** Every clause of a snapshot in order, with text (REFERENCE_ONLY or purged text reads as ''). */
export async function readSnapshotClauses(
  tx: Tx,
  tenantId: TenantId,
  snapshotId: string,
): Promise<SnapshotClauseText[]> {
  const rows: ClauseRow[] = [];
  for (;;) {
    const page = await listClauses(tx, tenantId, snapshotId, {
      afterSeq: rows.at(-1)?.seq,
      limit: PAGE,
    });
    rows.push(...page);
    if (page.length < PAGE) return rows.map(asText);
  }
}

/** The advisory clause diff (`diffSourceSnapshots` without the query), over clauses already read. */
export function diffClauseTexts(
  from: readonly SnapshotClauseText[],
  to: readonly SnapshotClauseText[],
): readonly SourceDiffEntry[] {
  const asDiff = (c: SnapshotClauseText) => ({
    id: c.clauseId,
    seq: c.seq,
    anchor: c.anchor,
    lineageKey: c.lineageKey,
    headingPath: c.headingPath,
    text: c.text,
    contentHash: c.contentHash,
    looseHash: c.looseHash,
  });
  return diffClauses(from.map(asDiff), to.map(asDiff)).entries;
}

/**
 * Segments Confluence storage XHTML the way an import does, with the default clause-ID pattern
 * (pure; fixtures, tests and the drafter eval). Clause IDs are synthetic and stable:
 * `cls_01JF<seed, 2 digits><seq, 20 digits>`; the lineage key is the anchor.
 */
export function segmentStorageXhtml(xhtml: string, seed: number): SnapshotClauseText[] {
  const normalized = normalizeBody({ format: 'STORAGE', xhtml });
  if (!normalized.ok) throw new Error(`storage body did not normalize: ${normalized.failure.kind}`);
  const pattern = compileClauseIdPattern();
  if (!pattern.ok) throw new Error('default clause ID pattern did not compile');
  const segmented = segment(normalized.model, pattern.matcher);
  if (!segmented.ok) throw new Error('storage body has too many clauses');
  const prefix = `cls_01JF${String(seed % 100).padStart(2, '0')}`;
  return segmented.clauses.map((c) => ({
    clauseId: `${prefix}${String(c.seq).padStart(20, '0')}`,
    seq: c.seq,
    anchor: c.anchor,
    label: c.explicitClauseId ?? null,
    headingPath: c.headingPath,
    text: c.text,
    operative: c.operativeHint,
    lineageKey: c.anchor,
    contentHash: c.contentHash,
    looseHash: c.looseHash,
  }));
}
