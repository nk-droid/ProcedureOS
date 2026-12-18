import type { AppPrincipalReason, ContinuationRef } from './iam/principal-policy.js';
import type { CorrelationId, TenantId } from './ids.js';
import type { Instant } from './time.js';

/**
 * Trusted request context (S00 §7.3, T02-001). The kernel derives it from verified FIT claims and
 * server-side registries only; request bodies never contribute identity, tenant or surface.
 */

export const SURFACES = [
  'UI_GLOBAL_PAGE',
  'UI_PROJECT_PAGE',
  'UI_ISSUE_PANEL',
  'UI_MACRO',
  'UI_ADMIN',
  'ROVO_ACTION',
  'MCP_TOOL',
  'PRODUCT_TRIGGER',
  'LIFECYCLE',
  'SCHEDULED',
  'WORKER',
] as const;
export type Surface = (typeof SURFACES)[number];

export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const PRINCIPAL_TYPES = ['USER', 'AGENT_ON_BEHALF_OF_USER', 'APP', 'SYSTEM_JOB'] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPES)[number];

export const AGENT_KINDS = ['ROVO', 'MCP'] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export type Principal =
  | { readonly type: 'USER'; readonly accountId: string }
  | {
      readonly type: 'AGENT_ON_BEHALF_OF_USER';
      readonly accountId: string;
      readonly agent: AgentKind;
      readonly toolKey: string;
    }
  /** Triggers, scheduled reconciliation and lifecycle; limited to app-permitted operations (§7.4). */
  | { readonly type: 'APP'; readonly reason: AppPrincipalReason }
  /** Worker continuing work a user command already authorized. */
  | { readonly type: 'SYSTEM_JOB'; readonly jobKey: string; readonly onBehalfOf?: string };

/**
 * Which data a request acts on (judge path A1/A2). `LIVE`: the installation's own tenant, read
 * from Atlassian as the caller. `SAMPLE`: the synthetic sample tenant the live tenant points to,
 * acted on as a synthetic persona; no Atlassian call is ever made with such a context.
 */
export const WORKSPACES = ['LIVE', 'SAMPLE'] as const;
export type Workspace = (typeof WORKSPACES)[number];

/** The real Atlassian account operating a sample persona (`SAMPLE` contexts only). */
export type WorkspaceOperator = { readonly accountId: string };

/** The data origin of rows a context writes: a sample workspace holds synthetic data only. */
export function workspaceDataOrigin(ctx: { readonly workspace: Workspace }): 'LIVE' | 'SYNTHETIC' {
  return ctx.workspace === 'SAMPLE' ? 'SYNTHETIC' : 'LIVE';
}

export type TrustedContext = {
  /** Derived from cloudId + environment (D-14); for `SAMPLE`, the live tenant's sample tenant. */
  readonly tenantId: TenantId;
  /** Set by the kernel only: `SAMPLE` comes from the context builder's sample routing. */
  readonly workspace: Workspace;
  /**
   * `SAMPLE` only: the verified account behind the persona `principal`. Audit rows record it
   * beside the persona.
   */
  readonly operator?: WorkspaceOperator;
  readonly installationId: string;
  readonly cloudId: string;
  readonly environment: Environment;
  readonly principal: Principal;
  readonly surface: Surface;
  /** Availability only; token values never leave the Atlassian gateway. */
  readonly tokens: { readonly user: boolean; readonly app: boolean };
  readonly correlationId: CorrelationId;
  readonly causationId?: string;
  /** `SYSTEM_JOB` only: the authorized user command the job continues (S03-DR-044). */
  readonly continuationOf?: ContinuationRef;
  /** Presentation only. */
  readonly locale: string;
  /** IANA zone; presentation only. */
  readonly timezone: string;
  /** From the kernel Clock. */
  readonly receivedAt: Instant;
};

/**
 * Lifecycle-only context before a tenant exists (PA-S02-05): the `installed` handler binds the
 * tenant inside `withUnboundTx`.
 */
export type UnboundContext = Omit<TrustedContext, 'tenantId' | 'surface'> & {
  readonly surface: 'LIFECYCLE';
};
