import type { ClauseDiffKind, SourceDiffEntry } from '@procedureos/contracts';

/**
 * The advisory clause diff between two snapshots of one source (S04 design §4.2, S04-DR-040–043;
 * T04-016). Pure: it works on stored clause fields and never reads page text beyond them. Clauses
 * pair up by identity first (the same anchor, which for a clause with an explicit ID is that ID),
 * then by a format-insensitive hash, then by the closest wording under the same heading path.
 * `MOVED`, `SPLIT` and `MERGED` are not detected here (R2).
 */

/** What the diff reads of one stored clause. */
export type DiffClause = {
  readonly id: string;
  readonly seq: number;
  readonly anchor: string;
  readonly lineageKey: string;
  readonly headingPath: readonly string[];
  readonly text: string;
  readonly contentHash: string;
  readonly looseHash: string;
};

export type ClauseDiffResult = {
  readonly summary: Readonly<Record<ClauseDiffKind, number>>;
  /** Every clause that is not `UNCHANGED`: `to` order first, then the removed, in `from` order. */
  readonly entries: readonly SourceDiffEntry[];
};

/** A pair needs at least this share of common words to count as the same clause reworded. */
export const MIN_SIMILARITY = 0.5;
/** Beyond this many candidate pairs the global fallback is skipped (unpaired stay added/removed). */
const MAX_GLOBAL_PAIRS = 250_000;

const KINDS: readonly ClauseDiffKind[] = [
  'UNCHANGED',
  'EDITORIAL',
  'MODIFIED',
  'MOVED',
  'MODIFIED_MOVED',
  'ADDED',
  'REMOVED',
  'SPLIT',
  'MERGED',
];

const words = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 0),
  );

/** Jaccard similarity of the clauses' word sets, in [0, 1]. */
export function similarity(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (left.size === 0 && right.size === 0) return 1;
  let common = 0;
  for (const word of left) if (right.has(word)) common += 1;
  return common / (left.size + right.size - common);
}

function pairClosest(
  from: readonly DiffClause[],
  to: readonly DiffClause[],
  paired: Map<string, string>,
  usedTo: Set<string>,
  sameHeading: boolean,
): void {
  const open = from.filter((clause) => !paired.has(clause.id));
  const free = to.filter((clause) => !usedTo.has(clause.id));
  if (!sameHeading && open.length * free.length > MAX_GLOBAL_PAIRS) return;
  const candidates: { a: DiffClause; b: DiffClause; score: number }[] = [];
  for (const a of open) {
    for (const b of free) {
      if (sameHeading && a.headingPath.join('\u0000') !== b.headingPath.join('\u0000')) continue;
      const score = similarity(a.text, b.text);
      if (score >= MIN_SIMILARITY) candidates.push({ a, b, score });
    }
  }
  candidates.sort((x, y) => y.score - x.score || x.a.seq - y.a.seq || x.b.seq - y.b.seq);
  for (const { a, b } of candidates) {
    if (paired.has(a.id) || usedTo.has(b.id)) continue;
    paired.set(a.id, b.id);
    usedTo.add(b.id);
  }
}

export function diffClauses(
  from: readonly DiffClause[],
  to: readonly DiffClause[],
): ClauseDiffResult {
  const paired = new Map<string, string>(); // from clause id -> to clause id
  const usedTo = new Set<string>();

  const pairBy = (key: (clause: DiffClause) => string): void => {
    const free = new Map<string, DiffClause[]>();
    for (const clause of to) {
      if (usedTo.has(clause.id)) continue;
      const list = free.get(key(clause)) ?? [];
      list.push(clause);
      free.set(key(clause), list);
    }
    for (const clause of from) {
      if (paired.has(clause.id)) continue;
      const match = free.get(key(clause))?.shift();
      if (match === undefined) continue;
      paired.set(clause.id, match.id);
      usedTo.add(match.id);
    }
  };
  pairBy((clause) => clause.anchor);
  pairBy((clause) => clause.looseHash);
  pairClosest(from, to, paired, usedTo, true);
  pairClosest(from, to, paired, usedTo, false);

  const summary = Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<
    ClauseDiffKind,
    number
  >;
  const entries: SourceDiffEntry[] = [];
  const fromById = new Map(from.map((clause) => [clause.id, clause]));
  const pairedFrom = new Map([...paired].map(([a, b]) => [b, fromById.get(a)]));

  for (const clause of to) {
    const before = pairedFrom.get(clause.id);
    if (before === undefined) {
      summary.ADDED += 1;
      entries.push({
        kind: 'ADDED',
        toClauseIds: [clause.id as never],
        toAnchor: clause.anchor,
        lineageKey: clause.lineageKey,
      });
      continue;
    }
    const kind: ClauseDiffKind =
      before.contentHash === clause.contentHash
        ? 'UNCHANGED'
        : before.looseHash === clause.looseHash
          ? 'EDITORIAL'
          : 'MODIFIED';
    summary[kind] += 1;
    if (kind === 'UNCHANGED') continue;
    entries.push({
      kind,
      fromClauseId: before.id as never,
      toClauseIds: [clause.id as never],
      fromAnchor: before.anchor,
      toAnchor: clause.anchor,
      lineageKey: clause.lineageKey,
      similarity: Math.round(similarity(before.text, clause.text) * 1000) / 1000,
      textChange: kind === 'EDITORIAL' ? 'FORMAT_ONLY' : 'WORDING',
    });
  }
  for (const clause of from) {
    if (paired.has(clause.id)) continue;
    summary.REMOVED += 1;
    entries.push({
      kind: 'REMOVED',
      fromClauseId: clause.id as never,
      fromAnchor: clause.anchor,
      lineageKey: clause.lineageKey,
    });
  }
  return { summary, entries };
}
