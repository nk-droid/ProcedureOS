import { GetSourceResult } from '@procedureos/contracts';
import type { AgentBusPort, AgentCandidate, TraceClauseInput } from '@procedureos/contracts';
import { untrusted } from '../../domain/text.js';
import { z } from 'zod';
import { ToolStop, ask, link, okAnswer, pageOf } from '../answer.js';
import type { ToolAnswer } from '../answer.js';
import { UNPINNED_NOTE, resolveSource, scanClauseUsage, useView } from '../resolve.js';

/** The parts of a clause an answer uses; the bus has already checked the whole item. */
export const CLAUSE = z
  .object({
    clauseId: z.string(),
    anchor: z.string(),
    explicitClauseId: z.string().nullable(),
    operativeHint: z.string(),
    headingPath: z.array(z.string()),
    text: z.string(),
  })
  .loose();
const RESTRICTED = z.object({ restricted: z.literal(true) }).loose();
export const CLAUSE_ITEM = z.union([RESTRICTED, CLAUSE]);

const CLAUSE_PAGE = 200;
const CLAUSE_PAGES = 5;
const MAX_USES = 20;

const same = (a: string | null, b: string): boolean => a?.toLowerCase() === b.toLowerCase();

/**
 * `trace-clause`: where a clause of an imported SOP is used. The clause is found by its own
 * identifier (`SQ-4.5`) or anchor in the source's current snapshot; its use is read from the
 * citations of each procedure's current compiled version.
 */
export async function traceClause(
  bus: AgentBusPort,
  input: TraceClauseInput,
  aborted: () => boolean,
): Promise<ToolAnswer> {
  const wanted = input.clause;
  if (wanted === undefined) {
    throw new ToolStop('NEEDS_INPUT', 'Say which clause to trace, for example SQ-4.5.');
  }
  const { summary: source, partial } = await resolveSource(bus, input);
  const snapshotId = source.currentSnapshotId;
  if (snapshotId === null) {
    throw new ToolStop('NOT_FOUND', `Source ${source.sourceId} has no imported snapshot yet.`);
  }

  // The explicit identifier is a direct lookup; otherwise read the snapshot's clauses in order.
  const direct = await ask(
    bus,
    'getSourceClauses',
    { snapshotId, anchors: [`id:${wanted}`] },
    pageOf(CLAUSE_ITEM),
    { limit: 5 },
  );
  let pool = direct.items;
  const limits: string[] = [];
  const isRestricted = (item: unknown): boolean => RESTRICTED.safeParse(item).success;
  if (pool.some(isRestricted)) {
    throw new ToolStop('DENIED', 'You cannot read this SOP page, so its clauses are not shown.');
  }
  let clauses = pool.flatMap((item) => {
    const view = CLAUSE.safeParse(item);
    return view.success ? [view.data] : [];
  });
  if (clauses.length === 0) {
    pool = [];
    let cursor: string | undefined;
    for (let page = 0; page < CLAUSE_PAGES; page += 1) {
      const next = await ask(bus, 'getSourceClauses', { snapshotId }, pageOf(CLAUSE_ITEM), {
        limit: CLAUSE_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      pool.push(...next.items);
      cursor = next.nextCursor;
      if (cursor === undefined) break;
      if (page === CLAUSE_PAGES - 1)
        limits.push('Only the first clauses of a long SOP were searched.');
    }
    clauses = pool.flatMap((item) => {
      const view = CLAUSE.safeParse(item);
      return view.success &&
        (same(view.data.explicitClauseId, wanted) || same(view.data.anchor, wanted))
        ? [view.data]
        : [];
    });
  }
  if (clauses.length === 0) {
    throw new ToolStop(
      'NOT_FOUND',
      `No clause "${wanted.slice(0, 60)}" was found in the current import of this SOP.`,
    );
  }
  if (clauses.length > 1) {
    throw new ToolStop(
      'NEEDS_INPUT',
      'Several clauses match. Say which one by anchor.',
      clauses.slice(0, 10).map((c): AgentCandidate => ({ id: c.anchor, title: untrusted(c.text) })),
    );
  }
  const [clause] = clauses;
  if (clause === undefined) throw new ToolStop('NOT_FOUND', 'No such clause.');

  const detail = await ask(bus, 'getSource', { sourceId: source.sourceId }, GetSourceResult);
  if ('restricted' in detail) {
    throw new ToolStop('DENIED', 'You cannot read this SOP page, so its clauses are not shown.');
  }
  const snapshotIds = new Set<string>(detail.snapshots.map((s) => s.snapshotId));
  const usage = await scanClauseUsage(bus, snapshotIds, aborted);
  const uses = usage.uses.filter((use) => use.anchor === clause.anchor);
  const procedures = new Map(uses.map((use) => [use.procedureId, use.procedureKey]));
  limits.push(...usage.limits);
  if (uses.some((use) => !use.pinned)) limits.push(UNPINNED_NOTE);
  if (uses.length > MAX_USES)
    limits.push(`Only ${String(MAX_USES)} of ${String(uses.length)} uses are listed.`);
  if (partial) limits.push('More SOPs are imported than were listed.');

  return okAnswer({
    tool: 'trace-clause',
    summary:
      `Clause ${clause.explicitClauseId ?? clause.anchor} of source ${source.sourceId} (version ` +
      `${String(source.latestImportedVersion ?? 0)}) is cited by ${String(uses.length)} part(s) of ${String(procedures.size)} procedure(s).`,
    data: {
      sourceId: source.sourceId,
      snapshotId,
      clause: {
        clauseId: clause.clauseId,
        id: clause.explicitClauseId,
        anchor: clause.anchor,
        operativeHint: clause.operativeHint,
        headingPath: clause.headingPath.slice(-3).map((heading) => untrusted(heading)),
        excerpt: untrusted(clause.text),
      },
      usedBy: uses.slice(0, MAX_USES).map(useView),
    },
    links: [
      link('Open the source', 'source', { sourceId: source.sourceId }),
      ...[...procedures]
        .slice(0, 3)
        .map(([procedureId, key]) => link(`Open ${key}`, 'procedure', { procedureId })),
    ],
    limits,
  });
}
