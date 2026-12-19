import {
  CompilationResultView,
  ExecutionSummary,
  ExecutionView,
  GetIssueLinksResult,
  ListProcedureVersionsResult,
  ProcedureView,
  SourceSummary,
  parseId,
} from '@procedureos/contracts';
import type { AgentBusPort, AgentCandidate, ProcedureVersionItem } from '@procedureos/contracts';
import { citationsOf } from '../domain/citations.js';
import { untrusted } from '../domain/text.js';
import { ToolStop, ask, pageOf, tryAsk } from './answer.js';

/** Runs and sources listed per resolution; more are not searched, and the answer says so. */
const RUN_SCAN = 15;
const SOURCE_PAGE = 100;

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{1,20}-\d{1,9}$/;
const ISSUE_ID = /^\d{1,20}$/;

/** IDs are upper-case ULIDs; a model may hand them back in lower case. */
export function normalizeId(value: string, prefix: 'run' | 'src'): string | null {
  const [head, tail] = [value.slice(0, prefix.length + 1), value.slice(prefix.length + 1)];
  if (head.toLowerCase() !== `${prefix}_`) return null;
  const candidate = `${prefix}_${tail.toUpperCase()}`;
  return parseId(candidate, prefix).ok ? candidate : null;
}

export type RunInput = {
  readonly run?: string | undefined;
  readonly issueKey?: string | undefined;
  readonly issueId?: string | undefined;
  readonly pageIssueKey?: string | undefined;
};

export type ResolvedRun = {
  readonly runId: string;
  /** What the answer must say about the choice, for its `limits`. */
  readonly limits: readonly string[];
};

/** Other runs of the issue named in an answer. */
const MAX_OTHER_RUNS = 5;
/** Runs offered when the question names none that the user can see. */
const MAX_OFFERED = 5;

const NEED_RUN =
  'Say which run: a run id (run_...) or the Jira issue key the run is linked to, for example QR-101.';

/**
 * The run a question is about: an explicit run id, else the Jira issue it is linked to. A key
 * has no direct index, so the most recent readable runs are checked for a link that carries it;
 * an issue ID (from the Jira context) is looked up directly. An issue with several runs means its
 * newest one, and the answer says so: people know the issue, not the run ids. When the question
 * names no run, or one the user cannot see, the runs they can see are offered as candidates.
 */
export async function resolveRun(bus: AgentBusPort, input: RunInput): Promise<ResolvedRun> {
  let issueKey = input.issueKey;
  if (input.run !== undefined) {
    const id = normalizeId(input.run, 'run');
    if (id !== null) return { runId: id, limits: [] };
    if (!ISSUE_KEY.test(input.run)) {
      throw new ToolStop(
        'NEEDS_INPUT',
        `"run" must be a run id (run_...) or a Jira issue key. ${NEED_RUN}`,
      );
    }
    issueKey = input.run;
  }
  if (issueKey !== undefined && !ISSUE_KEY.test(issueKey)) {
    throw new ToolStop('NEEDS_INPUT', `That is not a Jira issue key. ${NEED_RUN}`);
  }
  if (input.issueId !== undefined && ISSUE_ID.test(input.issueId)) {
    const runs = await runsOfIssue(bus, input.issueId);
    return pickRun(runs, issueKey ?? 'this issue');
  }
  if (issueKey === undefined) {
    throw new ToolStop('NEEDS_INPUT', NEED_RUN, candidatesOf(await recentRuns(bus)));
  }

  const runs = await recentRuns(bus);
  const wanted = issueKey.toUpperCase();
  const page = input.pageIssueKey;
  return pickRun(
    runs.filter((run) => run.key?.toUpperCase() === wanted),
    issueKey,
    page === undefined || page.toUpperCase() === wanted
      ? ''
      : ` The person is looking at ${page}; use that key if they mean this issue.`,
    runs,
  );
}

type Run = { readonly runId: string; readonly linkedAt: string; readonly key?: string };

/** The runs of the issues behind the most recent readable runs, with the issue keys of today. */
async function recentRuns(bus: AgentBusPort): Promise<Run[]> {
  const list = await ask(bus, 'listExecutions', {}, pageOf(ExecutionSummary), { limit: RUN_SCAN });
  const issueIds = new Set<string>();
  for (const summary of list.items) {
    const view = await tryAsk(bus, 'getExecution', { runId: summary.runId }, ExecutionView);
    const issueId = view.ok ? view.value.linkedIssueRef?.issueId : undefined;
    if (issueId !== undefined) issueIds.add(issueId);
  }
  const runs: Run[] = [];
  for (const issueId of issueIds) runs.push(...(await runsOfIssue(bus, issueId)));
  return runs;
}

/** Runs to offer, by the issue key people know them by; none when there is nothing to offer. */
function candidatesOf(runs: readonly Run[]): readonly AgentCandidate[] | undefined {
  const byRun = new Map(
    runs.flatMap((run) => (run.key === undefined ? [] : [[run.runId, run.key]])),
  );
  if (byRun.size === 0) return undefined;
  return [...byRun].slice(0, MAX_OFFERED).map(([id, key]) => ({ id, title: untrusted(key) }));
}

async function runsOfIssue(bus: AgentBusPort, jiraIssueId: string): Promise<Run[]> {
  const links = await ask(bus, 'getIssueLinks', { jiraIssueId }, GetIssueLinksResult);
  return links.links.map((l) => ({
    runId: l.runId,
    linkedAt: l.createdAt,
    ...(l.issue === undefined ? {} : { key: l.issue.key }),
  }));
}

function pickRun(
  runs: readonly Run[],
  subject: string,
  hint = '',
  readable: readonly Run[] = [],
): ResolvedRun {
  const newestFirst = [...new Map(runs.map((run) => [run.runId, run])).values()].sort(
    (a, b) => Date.parse(b.linkedAt) - Date.parse(a.linkedAt),
  );
  const [newest, ...older] = newestFirst;
  if (newest === undefined) {
    // Same answer whether the run does not exist or the user may not read it.
    throw new ToolStop(
      'NOT_FOUND',
      `No run linked to ${subject} is visible to you.${hint}`,
      candidatesOf(readable),
    );
  }
  if (older.length === 0) return { runId: newest.runId, limits: [] };
  const others = older.slice(0, MAX_OTHER_RUNS).map((run) => run.runId);
  const more = older.length > others.length ? ' and more' : '';
  return {
    runId: newest.runId,
    limits: [
      `${String(newestFirst.length)} runs are linked to ${subject}; this is the newest. ` +
        `Ask by run id for another: ${others.join(', ')}${more}.`,
    ],
  };
}

export type SourceInput = {
  readonly source?: string | undefined;
  readonly pageId?: string | undefined;
};

export type ResolvedSource = {
  readonly summary: SourceSummary;
  /** More sources exist than the list read. */
  readonly partial: boolean;
};

/**
 * The imported SOP a question is about: a `src_` id, a Confluence page id (the call's context
 * supplies one when absent) or a title, case-insensitive; the only source when none is named.
 */
export async function resolveSource(
  bus: AgentBusPort,
  input: SourceInput,
): Promise<ResolvedSource> {
  const page = await ask(bus, 'listSources', {}, pageOf(SourceSummary), { limit: SOURCE_PAGE });
  const all = page.items;
  const partial = page.nextCursor !== undefined;
  if (all.length === 0) throw new ToolStop('NOT_FOUND', 'No imported SOP is visible to you.');

  const wanted = input.source;
  let matches: SourceSummary[];
  if (wanted !== undefined) {
    const id = normalizeId(wanted, 'src');
    const lower = wanted.toLowerCase();
    matches =
      id === null
        ? [
            ...all.filter((s) => s.externalId === wanted),
            ...all.filter((s) => s.title?.toLowerCase() === lower),
          ]
        : all.filter((s) => s.sourceId === id);
    if (matches.length === 0 && id === null) {
      matches = all.filter((s) => s.title?.toLowerCase().includes(lower) === true);
    }
  } else if (input.pageId !== undefined) {
    matches = all.filter((s) => s.externalId === input.pageId);
    if (matches.length === 0) matches = all.length === 1 ? all : [];
  } else {
    matches = all;
  }
  const unique = [...new Map(matches.map((s) => [s.sourceId, s])).values()];
  const [only] = unique;
  if (only !== undefined && unique.length === 1) return { summary: only, partial };
  const pool = unique.length === 0 ? all : unique;
  throw new ToolStop(
    unique.length === 0 && wanted !== undefined ? 'NOT_FOUND' : 'NEEDS_INPUT',
    unique.length === 0 && wanted !== undefined
      ? 'No imported SOP matches that name. Pick one of the candidates by id.'
      : 'Several SOPs are imported. Say which one by id or title.',
    pool
      .slice(0, 10)
      .map((s): AgentCandidate => ({ id: s.sourceId, title: untrusted(s.title ?? s.externalId) })),
  );
}

/** Procedures read per answer; each costs two more reads. */
const PROCEDURE_SCAN = 10;

/** One part of a procedure version that cites a clause. */
export type ClauseUse = {
  readonly procedureId: string;
  readonly procedureKey: string;
  readonly version: string;
  readonly state: string;
  readonly kind: string;
  readonly element: string;
  readonly anchor: string;
  /** False when the procedure names the clause but not the SOP version it was written against. */
  readonly pinned: boolean;
};

export type UsageScan = {
  readonly uses: readonly ClauseUse[];
  /** What the scan read and what it left out, for the answer's `limits`. */
  readonly limits: readonly string[];
};

/** The newest published version with a compilation, else the newest version with one. */
function currentVersion(items: readonly ProcedureVersionItem[]): ProcedureVersionItem | undefined {
  const compiled = items.filter((item) => item.compilationId !== undefined);
  return compiled.find((item) => item.state === 'PUBLISHED') ?? compiled[0];
}

/**
 * Where procedures rely on a source's clauses: the citations of each readable procedure's current
 * compiled version, as the web app shows them. A citation pinned to another SOP's snapshot is
 * left out; one that pins none is kept and marked.
 */
export async function scanClauseUsage(
  bus: AgentBusPort,
  snapshotIds: ReadonlySet<string>,
  aborted: () => boolean,
): Promise<UsageScan> {
  const page = await ask(bus, 'listProcedures', {}, pageOf(ProcedureView), {
    limit: PROCEDURE_SCAN,
  });
  const uses: ClauseUse[] = [];
  let unread = 0;
  for (const procedure of page.items) {
    if (aborted()) break;
    const versions = await tryAsk(
      bus,
      'listProcedureVersions',
      { procedureId: procedure.id },
      ListProcedureVersionsResult,
    );
    if (!versions.ok) {
      unread += 1;
      continue;
    }
    const version = currentVersion(versions.value.items);
    if (version === undefined) continue; // nothing compiled, so nothing cited
    const compiled = await tryAsk(
      bus,
      'getCompilationResult',
      { compilationId: version.compilationId, include: ['ir'] },
      CompilationResultView,
    );
    if (!compiled.ok || compiled.value.ir === undefined) {
      unread += 1;
      continue;
    }
    for (const cited of citationsOf(compiled.value.ir)) {
      if (cited.snapshotId !== null && !snapshotIds.has(cited.snapshotId)) continue;
      uses.push({
        procedureId: procedure.id,
        procedureKey: procedure.key,
        version: version.semver,
        state: version.state,
        kind: cited.kind,
        element: cited.element,
        anchor: cited.anchor,
        pinned: cited.snapshotId !== null,
      });
    }
  }
  const limits = ['Only the current version of each procedure you can read was searched.'];
  if (page.nextCursor !== undefined) {
    limits.push(`Only the first ${String(PROCEDURE_SCAN)} procedures were searched.`);
  }
  if (unread > 0) limits.push(`${String(unread)} procedure(s) could not be read.`);
  return { uses, limits };
}

/** Said when an answer rests on citations that name a clause without the SOP version. */
export const UNPINNED_NOTE =
  'Some parts name the clause without the SOP version they were written against; they are matched by clause number.';

export const useView = (use: ClauseUse) => ({
  procedure: use.procedureKey,
  version: use.version,
  versionState: use.state,
  kind: use.kind,
  element: use.element,
  sopVersionPinned: use.pinned,
});

/**
 * The procedure a draft is saved under: an ID, key or name, or the only one the user can read.
 * A tool never creates one; when none fits, a person does that in ProcedureOS.
 */
export async function resolveProcedure(
  bus: AgentBusPort,
  wanted: string | undefined,
): Promise<{ readonly procedureId: string; readonly procedureKey: string }> {
  const page = await ask(bus, 'listProcedures', { status: 'ACTIVE' }, pageOf(ProcedureView), {
    limit: SOURCE_PAGE,
  });
  const all = page.items;
  if (all.length === 0) {
    throw new ToolStop(
      'NEEDS_INPUT',
      'A draft is saved under an existing procedure and none is visible to you. Create one in ProcedureOS first.',
    );
  }
  let matches: readonly ProcedureView[] = all;
  if (wanted !== undefined) {
    const lower = wanted.toLowerCase();
    matches = all.filter((p) =>
      [p.id, p.key, p.name].some((value) => value.toLowerCase() === lower),
    );
    if (matches.length === 0) matches = all.filter((p) => p.name.toLowerCase().includes(lower));
  }
  const [only] = matches;
  if (only !== undefined && matches.length === 1) {
    return { procedureId: only.id, procedureKey: only.key };
  }
  throw new ToolStop(
    'NEEDS_INPUT',
    matches.length === 0
      ? 'No procedure matches that name. Pick one of the candidates to save the draft under.'
      : 'Say which procedure to save the draft under.',
    (matches.length === 0 ? all : matches)
      .slice(0, 10)
      .map((p): AgentCandidate => ({ id: p.id, title: untrusted(p.name) })),
  );
}
