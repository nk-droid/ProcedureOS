import { AGENT_ANSWER_MAX_BYTES, AGENT_HUMAN_ONLY, buildDeepLink } from '@procedureos/contracts';
import type {
  AgentAnswer,
  AgentBusFailure,
  AgentBusPort,
  AgentCandidate,
  AgentStatus,
  AgentToolKey,
  DeepLinkRouteName,
} from '@procedureos/contracts';
import { z } from 'zod';
import type { ZodType } from 'zod';

/** A tool stops early with an answer the model can read (never a stack trace or a stored value). */
export class ToolStop extends Error {
  constructor(
    readonly status: Exclude<AgentStatus, 'OK'>,
    readonly summary: string,
    readonly candidates?: readonly AgentCandidate[],
  ) {
    super(summary);
  }
}

/** The status a bus rejection becomes. Anything the user may not see is reported alike. */
export function statusOfFailure(code: string): Exclude<AgentStatus, 'OK'> {
  if (code === 'NOT_FOUND') return 'NOT_FOUND';
  if (code === 'FORBIDDEN' || code === 'UNAUTHENTICATED' || code === 'SOD_VIOLATION') {
    return 'DENIED';
  }
  return 'ERROR';
}

export const stopOf = (failure: AgentBusFailure): ToolStop =>
  new ToolStop(statusOfFailure(failure.code), failure.message);

/** Reads through the query bus and parses the result with its contract; a rejection stops. */
export async function ask<T>(
  bus: AgentBusPort,
  name: string,
  params: Readonly<Record<string, unknown>>,
  schema: ZodType<T>,
  page?: { readonly limit?: number; readonly cursor?: string },
): Promise<T> {
  const outcome = await bus.query(name, params, page);
  if (!outcome.ok) throw stopOf(outcome.failure);
  return parseResult(schema, outcome.result);
}

/** The same, for a failure the tool wants to handle itself. */
export async function tryAsk<T>(
  bus: AgentBusPort,
  name: string,
  params: Readonly<Record<string, unknown>>,
  schema: ZodType<T>,
  page?: { readonly limit?: number; readonly cursor?: string },
): Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly stop: ToolStop }
> {
  const outcome = await bus.query(name, params, page);
  if (!outcome.ok) return { ok: false, stop: stopOf(outcome.failure) };
  return { ok: true, value: parseResult(schema, outcome.result) };
}

function parseResult<T>(schema: ZodType<T>, result: unknown): T {
  const parsed = schema.safeParse(result);
  if (!parsed.success) throw new ToolStop('ERROR', 'ProcedureOS returned an unexpected answer.');
  return parsed.data;
}

/** A page of items, as a LIST query answers (the bus has already checked each item). */
export const pageOf = <T>(item: ZodType<T>) =>
  z.object({ items: z.array(item), nextCursor: z.string().optional() }).loose();

/** A link inside the app, before its site is known. */
export type AppLink = { readonly label: string; readonly path: string };

/** What a tool returns: an answer whose links are still in-app paths. */
export type ToolAnswer = Omit<AgentAnswer, 'links'> & { readonly links: readonly AppLink[] };

/** Full addresses when the site is known; no links otherwise, since a bare path leads nowhere. */
export function withAddresses(answer: ToolAnswer, base: string | undefined): AgentAnswer {
  return {
    ...answer,
    links:
      base === undefined
        ? []
        : answer.links.map(({ label, path }) => ({ label, url: base + path })),
  };
}

/** An in-app link; the route grammar rejects an ID or value that does not belong, which throws. */
export function link(
  label: string,
  route: DeepLinkRouteName,
  params: Readonly<Record<string, string>>,
  query?: Readonly<Record<string, string>>,
): AppLink {
  return { label, path: buildDeepLink(route, params as never, query as never) };
}

export type AnswerParts = {
  readonly tool: AgentToolKey;
  readonly summary: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly links?: readonly AppLink[];
  readonly limits?: readonly string[];
};

export const okAnswer = (parts: AnswerParts): ToolAnswer => ({
  status: 'OK',
  tool: parts.tool,
  summary: parts.summary,
  data: parts.data ?? {},
  links: parts.links ?? [],
  limits: parts.limits ?? [],
  humanOnly: AGENT_HUMAN_ONLY,
});

export const stopAnswer = (
  tool: AgentToolKey,
  stop: ToolStop,
  limits: readonly string[] = [],
): AgentAnswer => ({
  status: stop.status,
  tool,
  summary: stop.summary,
  data: {},
  ...(stop.candidates === undefined ? {} : { candidates: stop.candidates }),
  links: [],
  limits,
  humanOnly: AGENT_HUMAN_ONLY,
});

const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * Keeps an answer under about 24 KiB by cutting the longest list in `data` until it fits, and
 * says so in `limits`. Summaries, links and limits are never cut.
 */
export function fitAnswer(answer: AgentAnswer): AgentAnswer {
  if (size(answer) <= AGENT_ANSWER_MAX_BYTES) return answer;
  const data: Record<string, unknown> = { ...answer.data };
  const cut = new Set<string>();
  while (size({ ...answer, data }) > AGENT_ANSWER_MAX_BYTES) {
    let longest: string | undefined;
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value) && value.length > 0) {
        const best = longest === undefined ? undefined : data[longest];
        if (!Array.isArray(best) || value.length > best.length) longest = key;
      }
    }
    if (longest === undefined) break;
    const list = data[longest] as unknown[];
    data[longest] = list.slice(0, Math.floor(list.length / 2));
    cut.add(longest);
  }
  const note = `The answer was shortened to fit its size limit; lists cut: ${[...cut].join(', ')}.`;
  return { ...answer, data, limits: [...answer.limits, note] };
}
