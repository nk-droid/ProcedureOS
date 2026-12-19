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
  readonly bus: AgentBusPort;
  readonly ctx: AgentCallContext;
  readonly signal: AbortSignal;
};

export type AgentOutcome = {
  readonly answer: AgentAnswer;
  /** Names of the body keys received, for the log line. */
  readonly bodyKeys: readonly string[];
  /** Set when a tool failed for a reason of its own (the class name, never a message). */
  readonly defect?: string;
};

/** The module's public service: the tool keys it serves, and one call. */
export type AgentGateway = {
  has(toolKey: string): toolKey is AgentToolKey;
  invoke(call: AgentCall): Promise<AgentOutcome>;
};

export function createAgentGateway(): AgentGateway {
  return {
    has: (toolKey): toolKey is AgentToolKey => isAgentToolKey(toolKey),
    async invoke({ toolKey, body, bus, ctx, signal }) {
      const input = parseBody(body);
      try {
        const answer = await TOOL_TABLE[toolKey](bus, input, ctx, () => signal.aborted);
        const base =
          input.site === undefined || ctx.appPath === undefined
            ? undefined
            : input.site + ctx.appPath;
        return { answer: fitAnswer(withAddresses(answer, base)), bodyKeys: input.keys };
      } catch (error) {
        if (error instanceof ToolStop) {
          return { answer: stopAnswer(toolKey, error), bodyKeys: input.keys };
        }
        // A defect: the model gets a plain ERROR and the route logs only the error's class.
        return {
          answer: stopAnswer(
            toolKey,
            new ToolStop('ERROR', 'ProcedureOS could not answer this right now.'),
          ),
          bodyKeys: input.keys,
          defect: error instanceof Error ? error.constructor.name : 'unknown',
        };
      }
    },
  };
}

export const AGENT_TOOLS: readonly AgentToolKey[] = AGENT_TOOL_KEYS;
