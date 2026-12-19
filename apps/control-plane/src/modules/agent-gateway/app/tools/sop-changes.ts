import { DiffSourceSnapshotsResult, GetSourceResult } from '@procedureos/contracts';
import type { AgentBusPort, SopChangesInput } from '@procedureos/contracts';
import { untrusted } from '../../domain/text.js';
import { ToolStop, ask, link, okAnswer, pageOf } from '../answer.js';
import type { ToolAnswer } from '../answer.js';
import { CLAUSE, CLAUSE_ITEM } from './trace-clause.js';
import { UNPINNED_NOTE, resolveSource, scanClauseUsage, useView } from '../resolve.js';
import type { ClauseUse } from '../resolve.js';

const MAX_CHANGES = 15;
const MAX_AFFECTED = 6;
const NOT_CHANGES = new Set(['UNCHANGED', 'EDITORIAL']);

/**
 * `sop-changes`: what differs between the two most recent imported snapshots of an SOP, and
 * which parts of the current procedure versions cite the clauses that changed. It reads what was imported; it does
 * not fetch the page again, so the answer says when the last import was.
 */
export async function sopChanges(
  bus: AgentBusPort,
  input: SopChangesInput,
  aborted: () => boolean,
): Promise<ToolAnswer> {
  const { summary: found, partial } = await resolveSource(bus, input);
  const source = await ask(bus, 'getSource', { sourceId: found.sourceId }, GetSourceResult);
  if ('restricted' in source) {
    throw new ToolStop('DENIED', 'You cannot read this SOP page, so its changes are not shown.');
  }
  const links = [link('Open the source', 'source', { sourceId: source.sourceId })];
  const [latest, previous] = source.snapshots; // newest first
  if (latest === undefined) {
    throw new ToolStop('NOT_FOUND', `Source ${source.sourceId} has no imported snapshot yet.`);
  }
  const lastImport = { version: latest.sourceVersion, importedAt: latest.retrievedAt };
  if (previous === undefined) {
    return okAnswer({
      tool: 'sop-changes',
      summary: `Source ${source.sourceId} has one imported snapshot (version ${String(latest.sourceVersion)}, imported ${latest.retrievedAt}); there is nothing to compare yet.`,
      data: { sourceId: source.sourceId, lastImport, changes: [] },
      links,
    });
  }

  const diff = await ask(
    bus,
    'diffSourceSnapshots',
    { fromSnapshotId: previous.snapshotId, toSnapshotId: latest.snapshotId },
    DiffSourceSnapshotsResult,
  );
  if ('restricted' in diff) {
    throw new ToolStop('DENIED', 'You cannot read this SOP page, so its changes are not shown.');
  }
  const changed = diff.entries.filter(
    (entry) =>
      !NOT_CHANGES.has(entry.kind) && !(entry.kind === 'MOVED' && entry.textChange === 'NONE'),
  );
  const snapshotIds = new Set<string>(source.snapshots.map((s) => s.snapshotId));
  const usage = await scanClauseUsage(bus, snapshotIds, aborted);
  const usesOf = (anchors: readonly (string | undefined)[]): ClauseUse[] =>
    usage.uses.filter((use) => anchors.includes(use.anchor));

  const shown = changed.slice(0, MAX_CHANGES);
  const limits: string[] = [];
  const excerpts = new Map<string, string>();
  // One short excerpt per changed clause: the new wording, or the old one for a removal.
  for (const [snapshotId, anchors] of [
    [
      latest.snapshotId,
      shown.flatMap((e) => (e.kind === 'REMOVED' || e.toAnchor === undefined ? [] : [e.toAnchor])),
    ],
    [
      previous.snapshotId,
      shown.flatMap((e) =>
        e.kind === 'REMOVED' && e.fromAnchor !== undefined ? [e.fromAnchor] : [],
      ),
    ],
  ] as const) {
    if (anchors.length === 0) continue;
    const page = await ask(
      bus,
      'getSourceClauses',
      { snapshotId, anchors: [...anchors] },
      pageOf(CLAUSE_ITEM),
      { limit: MAX_CHANGES },
    );
    for (const item of page.items) {
      const view = CLAUSE.safeParse(item);
      if (view.success) excerpts.set(view.data.anchor, view.data.text);
    }
  }
  if (changed.length > MAX_CHANGES) {
    limits.push(
      `Only ${String(MAX_CHANGES)} of ${String(changed.length)} changed clauses are listed.`,
    );
  }
  limits.push(...usage.limits);
  if (shown.some((e) => usesOf([e.fromAnchor, e.toAnchor]).some((use) => !use.pinned))) {
    limits.push(UNPINNED_NOTE);
  }
  if (partial) limits.push('More SOPs are imported than were listed.');

  const counts = Object.fromEntries(Object.entries(diff.summary).filter(([, n]) => n > 0));
  return okAnswer({
    tool: 'sop-changes',
    summary:
      `Source ${source.sourceId} changed from version ${String(diff.fromVersion)} to ${String(diff.toVersion)} ` +
      `(last import ${latest.retrievedAt}): ${String(changed.length)} clause(s) added, removed or reworded.`,
    data: {
      sourceId: source.sourceId,
      lastImport,
      compared: { from: diff.fromVersion, to: diff.toVersion },
      counts,
      changes: shown.map((entry) => {
        const anchor = entry.kind === 'REMOVED' ? entry.fromAnchor : entry.toAnchor;
        const affects = usesOf([entry.fromAnchor, entry.toAnchor]);
        const text = anchor === undefined ? undefined : excerpts.get(anchor);
        return {
          change: entry.kind,
          ...(entry.textChange === undefined ? {} : { textChange: entry.textChange }),
          anchor: anchor ?? null,
          ...(text === undefined ? {} : { excerpt: untrusted(text) }),
          affects: affects.slice(0, MAX_AFFECTED).map(useView),
          affectedCount: affects.length,
        };
      }),
    },
    links,
    limits,
  });
}
