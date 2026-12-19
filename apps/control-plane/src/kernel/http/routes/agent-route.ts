import { createHash } from 'node:crypto';
import { AGENT_ANY_TOOL_KEYS, isAgentToolKey } from '@procedureos/contracts';
import type {
  AgentAnswer,
  AgentBusPort,
  AgentBusResult,
  AgentCallContext,
  AgentToolKey,
  CorrelationId,
} from '@procedureos/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { BuiltContext } from '../../fit/context-builder.js';
import type { RouteDispatcher } from '../dispatch.js';
import { errorResponse, mapError } from '../error-mapper.js';
import type { KernelServer } from '../types.js';
import type { Authenticate } from './bus-route.js';

export const AGENT_ROUTE = '/v1/agent/:toolKey';

/** What the route needs of the agent gateway module (its public service, seen structurally). */
export type AgentGatewayService = {
  has(toolKey: string): boolean;
  invoke(call: {
    readonly toolKey: AgentToolKey;
    readonly body: unknown;
    readonly bus: AgentBusPort;
    readonly sample: () => Promise<AgentBusPort | null>;
    readonly ctx: AgentCallContext;
    readonly signal: AbortSignal;
  }): Promise<{
    readonly answer: AgentAnswer;
    readonly bodyKeys: readonly string[];
    readonly workspace: 'LIVE' | 'SAMPLE';
    readonly defect?: string;
  }>;
};

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A command ID derived from its idempotency key, so a replayed call is the same command. */
function commandIdFor(idempotencyKey: string): string {
  const bytes = createHash('sha256').update(idempotencyKey).digest();
  let id = '';
  // A ULID's first character is 0-7 (its timestamp must fit 48 bits).
  id += CROCKFORD.charAt((bytes[0] ?? 0) % 8);
  for (let i = 1; i < 26; i += 1) id += CROCKFORD.charAt((bytes[i] ?? 0) % 32);
  return id;
}

const ENVIRONMENT_ARI = /^ari:cloud:ecosystem::environment\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/i;

/** The app's global page on any site, from the environment the verified token names. */
export function appPathOf(environmentId: string | undefined): string | undefined {
  const match = ENVIRONMENT_ARI.exec(environmentId ?? '');
  return match === null ? undefined : `/jira/apps/${String(match[1])}/${String(match[2])}`;
}

/**
 * The tools' only road to data: the same dispatchers the bus routes use, so token scoping,
 * metering and every pipeline stage (including the agent's own `agent.use` check) apply. A
 * rejection becomes the kernel's safe message; nothing else about it leaves this function.
 */
function busPort(deps: {
  readonly queries: RouteDispatcher;
  /** `null`: a read-only port, which refuses every command. */
  readonly commands: RouteDispatcher | null;
  readonly built: BuiltContext;
  readonly correlationId: CorrelationId;
  readonly signal: AbortSignal;
  readonly log: FastifyBaseLogger;
}): AgentBusPort {
  const { built, correlationId, signal, log } = deps;
  const run = async (
    dispatcher: RouteDispatcher,
    name: string,
    body: unknown,
  ): Promise<AgentBusResult> => {
    try {
      const response = await dispatcher.dispatch({ name, built, body, correlationId, signal, log });
      const result = (response.body as { result?: unknown } | null)?.result;
      return { ok: true, result };
    } catch (error) {
      const { response, unexpected } = mapError(error, correlationId);
      if (unexpected) log.error({ err: error, tool: name }, 'agent.bus_error');
      const { code, messageKey, message } = response.body.error;
      return { ok: false, failure: { code, messageKey, message } };
    }
  };
  return {
    query: (name, params, page) =>
      run(deps.queries, name, {
        query: name,
        schemaVersion: '1',
        params,
        ...(page === undefined ? {} : { page }),
      }),
    command: (name, payload, idempotencyKey) => {
      if (deps.commands === null) {
        const { code, messageKey, message } = errorResponse('FORBIDDEN', correlationId).body.error;
        return Promise.resolve({ ok: false, failure: { code, messageKey, message } });
      }
      return run(deps.commands, name, {
        command: name,
        schemaVersion: '1',
        commandId: commandIdFor(idempotencyKey),
        idempotencyKey,
        payload,
      });
    },
  };
}

/**
 * `POST /v1/agent/{toolKey}` (platform depth #5). Authenticated like the bus routes, tenant
 * binding required. Only an `AGENT_ON_BEHALF_OF_USER` is served, and a surface whose tool key is
 * one of the five tools may call only that tool. A body that asks for the sample workspace is served
 * from the tenant's own sample tenant through a read-only bus, as a persona the server fixes. Once authenticated, a domain outcome is an HTTP 200
 * whose `status` the model can read; only the refusals above are HTTP errors. One log line per
 * call carries the tool, status, duration and the NAMES of the body keys, never values.
 */
export function registerAgentRoute(
  app: KernelServer,
  options: {
    readonly gateway: AgentGatewayService;
    readonly queries: RouteDispatcher;
    readonly commands: RouteDispatcher;
    readonly authenticate: Authenticate;
    /** The same call in the tenant's sample workspace (`ContextBuilder.sampleForAgent`). */
    readonly sample: (built: BuiltContext) => Promise<BuiltContext | null>;
    readonly deadlineMs: number;
  },
): void {
  const { gateway, authenticate } = options;
  app.post(
    AGENT_ROUTE,
    {
      config: { kind: 'agent', deadlineMs: options.deadlineMs },
      onRequest: authenticate('REQUIRED'),
    },
    async (request, reply) => {
      const built = request.built;
      if (built === null) throw new Error('S1 did not run');
      const refuse = (code: 'FORBIDDEN' | 'NOT_FOUND') => {
        const failure = errorResponse(code, request.correlationId);
        return reply.code(failure.status).send(failure.body);
      };
      const { principal } = built.context;
      const toolKey = (request.params as { toolKey?: string }).toolKey ?? '';
      if (principal.type !== 'AGENT_ON_BEHALF_OF_USER') return refuse('FORBIDDEN');
      if (!gateway.has(toolKey) || !isAgentToolKey(toolKey)) return refuse('NOT_FOUND');
      const surfaceTool = principal.toolKey;
      const anyTool = (AGENT_ANY_TOOL_KEYS as readonly string[]).includes(surfaceTool);
      if (!anyTool && surfaceTool !== toolKey) return refuse('FORBIDDEN');

      const appPath = appPathOf(request.fit?.environment.id);
      const started = performance.now();
      const call = {
        queries: options.queries,
        correlationId: request.correlationId,
        signal: request.deadline.signal,
        log: request.log,
      };
      const outcome = await gateway.invoke({
        toolKey,
        body: request.body,
        bus: busPort({ ...call, commands: options.commands, built }),
        sample: async () => {
          const sample = await options.sample(built);
          return sample === null ? null : busPort({ ...call, commands: null, built: sample });
        },
        ctx: {
          accountId: principal.accountId,
          receivedAt: built.context.receivedAt,
          ...(appPath === undefined ? {} : { appPath }),
        },
        signal: request.deadline.signal,
      });
      request.log.info(
        {
          tool: toolKey,
          status: outcome.answer.status,
          workspace: outcome.workspace,
          durationMs: Math.round(performance.now() - started),
          bodyKeys: outcome.bodyKeys,
          ...(outcome.defect === undefined ? {} : { defect: outcome.defect }),
        },
        'agent.call',
      );
      // The deadline may already have answered.
      if (reply.sent) return reply;
      return reply.code(200).send(outcome.answer);
    },
  );
}
