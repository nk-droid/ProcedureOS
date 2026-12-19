import { AGENT_TOOL_KEYS, isAgentToolKey } from '@procedureos/contracts';
import type {
  AgentAnswer,
  AgentBusPort,
  AgentCallContext,
  AgentToolKey,
} from '@procedureos/contracts';
import { parseBody } from '../domain/body.js';
import type { ParsedBody } from '../domain/body.js';
import { ToolStop, fitAnswer, stopAnswer, withAddresses } from './answer.js';
import type { ToolAnswer } from './answer.js';
import { draftFromSop } from './tools/draft-from-sop.js';
import { explainRoute } from './tools/explain-route.js';
import { openObligations } from './tools/open-obligations.js';
import { sopChanges } from './tools/sop-changes.js';
import { traceClause } from './tools/trace-clause.js';

export type ToolRun = (
  bus: AgentBusPort,
  input: ParsedBody,
  ctx: AgentCallContext,
  aborted: () => boolean,
) => Promise<ToolAnswer>;

/** One binding per tool. Each reaches data only through the bus port, as the calling agent. */
export const TOOL_TABLE: Readonly<Record<AgentToolKey, ToolRun>> = {
  'explain-route': (bus, input) => explainRoute(bus, input),
  'open-obligations': (bus, input) => openObligations(bus, input),
  'trace-clause': (bus, input, _ctx, aborted) => traceClause(bus, input, aborted),
  'sop-changes': (bus, input, _ctx, aborted) => sopChanges(bus, input, aborted),
  'draft-from-sop': (bus, input, ctx) => draftFromSop(bus, input, ctx),
};

export type AgentCall = {
  readonly toolKey: AgentToolKey;
  readonly body: unknown;
  /** The person's own workspace. */
  readonly bus: AgentBusPort;
  /** A read-only port on the tenant's sample workspace, or `null` when it has none ready. */
  readonly sample: () => Promise<AgentBusPort | null>;
  readonly ctx: AgentCallContext;
  readonly signal: AbortSignal;
};

export type AgentOutcome = {
  readonly answer: AgentAnswer;
  /** Names of the body keys received, for the log line. */
  readonly bodyKeys: readonly string[];
  /** The workspace the question was about. */
  readonly workspace: 'LIVE' | 'SAMPLE';
  /** Set when a tool failed for a reason of its own (the class name, never a message). */
  readonly defect?: string;
};

/** The module's public service: the tool keys it serves, and one call. */
export type AgentGateway = {
  has(toolKey: string): toolKey is AgentToolKey;
  invoke(call: AgentCall): Promise<AgentOutcome>;
};

/** Tools that start something. The agent only reads the sample workspace. */
const STARTS: ReadonlySet<AgentToolKey> = new Set(['draft-from-sop']);

const SAMPLE_NOTE =
  'This is the sample workspace: fictional records, not your Jira or Confluence. Links lead to them once the sample workspace is open in ProcedureOS.';
const SAMPLE_OFFER =
  'A sample workspace with fictional data is loaded on this site. If the person means that one, ask again with workspace "sample".';

/** The sample workspace's port for this tool, or the reason there is none. */
async function samplePort(toolKey: AgentToolKey, sample: AgentCall['sample']) {
  if (STARTS.has(toolKey)) {
    throw new ToolStop(
      'DENIED',
      'The agent only reads the sample workspace. Open it in ProcedureOS to start a draft there.',
    );
  }
  const bus = await sample();
  if (bus === null) {
    throw new ToolStop(
      'NOT_FOUND',
      'No sample workspace is loaded. A person loads one in ProcedureOS with "Try it with sample data".',
    );
  }
  return bus;
}

/**
 * What to add when the person's own workspace had no answer: whether a sample workspace is there to
 * ask about. The agent asks the person; it never switches by itself.
 */
async function sampleOffer(
  toolKey: AgentToolKey,
  stop: ToolStop,
  sample: AgentCall['sample'],
): Promise<readonly string[]> {
  if (STARTS.has(toolKey) || stop.status === 'ERROR') return [];
  // With choices to offer, only something that was named and not found may be in the sample.
  if (stop.candidates !== undefined && stop.status !== 'NOT_FOUND') return [];
  // The offer is an extra: failing to look for it must not cost the person the answer.
  const bus = await sample().catch(() => null);
  return bus === null ? [] : [SAMPLE_OFFER];
}

export function createAgentGateway(): AgentGateway {
  return {
    has: (toolKey): toolKey is AgentToolKey => isAgentToolKey(toolKey),
    async invoke({ toolKey, body, bus, sample, ctx, signal }) {
      const input = parseBody(body);
      const inSample = input.sample === true;
      const about = {
        bodyKeys: input.keys,
        workspace: inSample ? 'SAMPLE' : 'LIVE',
      } as const;
      try {
        const port = inSample ? await samplePort(toolKey, sample) : bus;
        const found = await TOOL_TABLE[toolKey](port, input, ctx, () => signal.aborted);
        const answer = inSample
          ? {
              ...found,
              summary: `Sample workspace: ${found.summary}`,
              limits: [SAMPLE_NOTE, ...found.limits],
            }
          : found;
        const base =
          input.site === undefined || ctx.appPath === undefined
            ? undefined
            : input.site + ctx.appPath;
        return { answer: fitAnswer(withAddresses(answer, base)), ...about };
      } catch (error) {
        if (error instanceof ToolStop) {
          const limits = inSample ? [SAMPLE_NOTE] : await sampleOffer(toolKey, error, sample);
          return { answer: stopAnswer(toolKey, error, limits), ...about };
        }
        // A defect: the model gets a plain ERROR and the route logs only the error's class.
        return {
          answer: stopAnswer(
            toolKey,
            new ToolStop('ERROR', 'ProcedureOS could not answer this right now.'),
          ),
          ...about,
          defect: error instanceof Error ? error.constructor.name : 'unknown',
        };
      }
    },
  };
}

export const AGENT_TOOLS: readonly AgentToolKey[] = AGENT_TOOL_KEYS;
