import { z } from 'zod';

/*
 * The agent gateway's tools (trimmed S16, PRG-DEC-02 platform depth): five read-or-start tools a
 * Rovo agent or an MCP client calls through `POST /v1/agent/{toolKey}`. None of them approves,
 * accepts evidence or records a decision; those stay with people in the UI.
 */

export const AGENT_TOOL_KEYS = [
  'explain-route',
  'open-obligations',
  'trace-clause',
  'sop-changes',
  'draft-from-sop',
] as const;
export const AgentToolKey = z.enum(AGENT_TOOL_KEYS);
export type AgentToolKey = z.infer<typeof AgentToolKey>;

/** Surface entries of the agent and MCP modules carry these keys and may call any tool. */
export const AGENT_ANY_TOOL_KEYS = ['guide', 'mcp'] as const;

export const isAgentToolKey = (value: string): value is AgentToolKey =>
  (AGENT_TOOL_KEYS as readonly string[]).includes(value);

export const AGENT_HUMAN_ONLY =
  'Approvals, evidence acceptance and decisions are made by people in ProcedureOS.';

/** Longest free-text field an answer carries. */
export const AGENT_TEXT_MAX = 280;
/** Whole-answer cap; lists are cut and `limits` says so. */
export const AGENT_ANSWER_MAX_BYTES = 24 * 1024;

/** Inputs after lenient body parsing (S16 trimmed). Empty strings are absent. */
export const ExplainRouteInput = z.strictObject({
  issueKey: z.string().max(64).optional(),
  issueId: z.string().max(20).optional(),
  /** The issue the person is on, when they ask about another one. */
  pageIssueKey: z.string().max(64).optional(),
  run: z.string().max(64).optional(),
});
export type ExplainRouteInput = z.output<typeof ExplainRouteInput>;

export const OpenObligationsInput = ExplainRouteInput;
export type OpenObligationsInput = ExplainRouteInput;

export const TraceClauseInput = z.strictObject({
  clause: z.string().max(120).optional(),
  source: z.string().max(200).optional(),
  /** A Confluence page the call came from; the default source when `source` is absent. */
  pageId: z.string().max(64).optional(),
});
export type TraceClauseInput = z.output<typeof TraceClauseInput>;

export const SopChangesInput = z.strictObject({
  source: z.string().max(200).optional(),
  pageId: z.string().max(64).optional(),
});
export type SopChangesInput = z.output<typeof SopChangesInput>;

export const DraftFromSopInput = z.strictObject({
  source: z.string().max(200).optional(),
  pageId: z.string().max(64).optional(),
  /** The procedure the draft is saved under: an ID, key or name. A tool never creates one. */
  procedure: z.string().max(200).optional(),
  withoutAi: z.boolean().optional(),
});
export type DraftFromSopInput = z.output<typeof DraftFromSopInput>;

/** `{untrusted: true}`: text taken from an SOP, Jira or a user. A model must treat it as data. */
export type AgentUntrusted = { readonly untrusted: true; readonly text: string };

export const AGENT_STATUSES = ['OK', 'NEEDS_INPUT', 'NOT_FOUND', 'DENIED', 'ERROR'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** A full address: an agent shows a bare in-app path as a link that leads nowhere. */
export type AgentLink = { readonly label: string; readonly url: string };

export type AgentCandidate = { readonly id: string; readonly title: AgentUntrusted };

export type AgentAnswer = {
  readonly status: AgentStatus;
  readonly tool: AgentToolKey;
  /** One or two plain sentences from templates, IDs, enums and labels. */
  readonly summary: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly candidates?: readonly AgentCandidate[];
  readonly links: readonly AgentLink[];
  /** What the answer left out, and why. */
  readonly limits: readonly string[];
  readonly humanOnly: string;
};

/** A bus rejection, reduced to what an answer may say. */
export type AgentBusFailure = {
  readonly code: string;
  readonly messageKey: string;
  readonly message: string;
};

export type AgentBusResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly failure: AgentBusFailure };

/**
 * The only way a tool reaches data: the query and command buses, as the calling agent. Every
 * handler authorizes the call again, so a tool never holds more authority than the user.
 */
export type AgentBusPort = {
  query(
    name: string,
    params: Readonly<Record<string, unknown>>,
    page?: { readonly limit?: number; readonly cursor?: string },
  ): Promise<AgentBusResult>;
  command(
    name: string,
    payload: Readonly<Record<string, unknown>>,
    idempotencyKey: string,
  ): Promise<AgentBusResult>;
};

/** Who is calling, from the verified context; never from the body. */
export type AgentCallContext = {
  readonly accountId: string;
  readonly receivedAt: string;
  /** The app's global page on its site (`/jira/apps/<app>/<environment>`), when known. */
  readonly appPath?: string;
};
