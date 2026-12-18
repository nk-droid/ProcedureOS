import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type {
  AuditWriter,
  Clock,
  CorrelationId,
  IdGenerator,
  OutboxWriter,
  SampleWorkspaceLoadResult,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import type { CommandBus, Database } from '@procedureos/kernel';
import type { SampleWorkspaceRouting } from '../kernel/fit/sample-routing.js';
import { errorResponse } from '../kernel/http/error-mapper.js';
import type { DispatchInput, HttpResult, RouteDispatcher } from '../kernel/http/dispatch.js';
import {
  SampleLoadError,
  SampleLoader,
  personaPrincipal,
  readPointer,
  readState,
  sampleAwareConfluence,
  sampleAwareJiraClients,
  sampleConfluenceSource,
  sampleJiraClients,
} from '../modules/sample/index.js';
import type { ConfluenceSourcePort } from '../modules/source/index.js';

/*
 * The sample workspace (judge path A1–A3, plans/specs/00-program/judge-path-and-ai-drafter.md §3)
 * wired into the process: the fixture Atlassian ports behind the live ones, the context builder's
 * routing, and the loader that fills a sample tenant after `loadSampleWorkspace` or
 * `resetSampleWorkspace` commit. Threat model: docs/security/sample-workspace-threat-model.md.
 */

/** Commands whose success the loader follows up. */
const LOADING_COMMANDS: ReadonlySet<string> = new Set([
  'loadSampleWorkspace',
  'resetSampleWorkspace',
]);

/** Reads a sample workspace records as a tour step (A3 step 1); the query writes no audit row. */
const AUDITED_SAMPLE_READS: ReadonlySet<string> = new Set(['getSourceClauses']);

export type SampleWorkspaceTelemetry = {
  readonly onLoaded?: (event: { readonly durationMs: number }) => void;
  /** `reason` is the refusal's reason code, never payload text. */
  readonly onLoadFailed?: (event: {
    readonly step: string;
    readonly code: string;
    readonly reason?: string;
  }) => void;
};

export type ComposedSampleWorkspace = {
  /** The Jira clients every consumer uses: the fixture for sample contexts. */
  readonly jira: (call: GatewayCall) => JiraClient;
  /** Wraps the live Confluence port the same way. */
  readonly confluence: (live: ConfluenceSourcePort) => ConfluenceSourcePort;
  /** For the context builder. */
  readonly routing: SampleWorkspaceRouting;
  readonly loader: SampleLoader;
  /** Binds the process's command bus, composed after the registry is sealed. */
  bindBus(bus: Pick<CommandBus, 'dispatch'>): void;
  /** The command route: runs the loader once a load or reset committed. */
  commands(inner: RouteDispatcher): RouteDispatcher;
  /** The query route: records the tour's audited reads in sample workspaces. */
  queries(inner: RouteDispatcher): RouteDispatcher;
};

export function composeSampleWorkspace(deps: {
  readonly db: Database;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly audit: Pick<AuditWriter, 'append'>;
  readonly outbox: OutboxWriter;
  /** The live Jira clients (the S15 gateway). */
  readonly jira: (call: GatewayCall) => JiraClient;
  /** The quality register's fields by key, with the names a site shows (S19 package). */
  readonly registerFields: Readonly<Record<string, { readonly label: string }>>;
  /** Runs an internal dispatch as `ctx` (`AtlassianTokens.runWithin`). */
  readonly within: <T>(ctx: TrustedContext, fn: () => Promise<T>) => Promise<T>;
  /** The IAM policy cache (`ComposedAuthorization.policies`), composed after this. */
  readonly policies: () => { invalidate(tenantId: TenantId): void };
  readonly telemetry?: SampleWorkspaceTelemetry;
}): ComposedSampleWorkspace {
  const { db, clock } = deps;
  let bus: Pick<CommandBus, 'dispatch'> | undefined;
  const loader = new SampleLoader({
    db,
    clock,
    ids: deps.ids,
    outbox: deps.outbox,
    within: deps.within,
    policies: {
      invalidate: (tenantId) => {
        deps.policies().invalidate(tenantId);
      },
    },
    bus: () => {
      if (bus === undefined) throw new Error('the sample loader runs only once the bus is bound');
      return bus;
    },
  });
  const fixtureJira = sampleJiraClients({ clock, registerFields: deps.registerFields });
  const fixtureConfluence = sampleConfluenceSource({
    clock,
    pageVersion: async (ctx) =>
      (await db.withReadTx(ctx, (tx) => readState(tx, ctx.tenantId)))?.sopPageVersion ?? 1,
  });

  const routing: SampleWorkspaceRouting = {
    persona: personaPrincipal,
    currentSampleTenant: async (live) => {
      const pointer = await db.withReadTx(live, (tx) => readPointer(tx, live.tenantId));
      return pointer?.status === 'READY' ? pointer.sampleTenantId : null;
    },
  };

  /** After a committed load or reset: retire the replaced tenant, fill the new one. */
  async function followUp(
    input: DispatchInput,
    result: HttpResult,
  ): Promise<HttpResult | undefined> {
    if (!LOADING_COMMANDS.has(input.name) || result.status !== 200 || !input.built.bound) {
      return undefined;
    }
    const body = result.body as {
      readonly ok: boolean;
      readonly result?: SampleWorkspaceLoadResult;
    };
    if (!body.ok || body.result?.created !== true) return undefined;
    const live = input.built.context;
    const created = body.result.sampleTenantId;
    const started = performance.now();
    try {
      const pointer = await db.withReadTx(live, (tx) => readPointer(tx, live.tenantId));
      const replaced = pointer?.retired.at(-1);
      if (replaced !== undefined) await loader.retire(live, replaced, created);
      await loader.fill(live, created);
    } catch (error) {
      deps.telemetry?.onLoadFailed?.(
        error instanceof SampleLoadError
          ? {
              step: error.step,
              code: error.code,
              ...(error.reason === undefined ? {} : { reason: error.reason }),
            }
          : { step: 'unknown', code: 'INTERNAL_ERROR' },
      );
      const failure = errorResponse('INTERNAL_ERROR', input.correlationId);
      return { status: failure.status, body: failure.body, headers: failure.headers };
    }
    deps.telemetry?.onLoaded?.({ durationMs: Math.round(performance.now() - started) });
    return { ...result, body: { ...body, result: { ...body.result, status: 'READY' } } };
  }

  /** A READ row for a tour read in a sample workspace, as the persona with its operator. */
  async function auditRead(ctx: TrustedContext, name: string, correlationId: CorrelationId) {
    await db.withTenantTx({ ...ctx, correlationId }, {}, (tx) =>
      deps.audit.append(tx, { kind: 'READ', action: name }),
    );
  }

  return {
    jira: sampleAwareJiraClients(deps.jira, fixtureJira),
    confluence: (live) => sampleAwareConfluence(live, fixtureConfluence),
    routing,
    loader,
    bindBus(bound) {
      bus = bound;
    },
    commands: (inner) => ({
      describe: (name) => inner.describe(name),
      dispatch: async (input) => {
        const result = await inner.dispatch(input);
        return (await followUp(input, result)) ?? result;
      },
    }),
    queries: (inner) => ({
      describe: (name) => inner.describe(name),
      dispatch: async (input) => {
        const result = await inner.dispatch(input);
        const { built } = input;
        if (
          built.bound &&
          built.context.workspace === 'SAMPLE' &&
          AUDITED_SAMPLE_READS.has(input.name) &&
          result.status === 200
        ) {
          await auditRead(built.context, input.name, input.correlationId);
        }
        return result;
      },
    }),
  };
}
