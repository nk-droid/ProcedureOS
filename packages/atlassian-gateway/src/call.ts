import type {
  AccessContext,
  Instant,
  PrefixedId,
  Surface,
  TrustedContext,
} from '@procedureos/contracts';
import type { GatewayMode, GatewayOperationClass } from './policy/operation-class.js';

/** A register scope an admin approved for background app reads (D-11, S15-DR-015). */
export type RegisterScopeRef = {
  /** Versioned context-contract reference, e.g. `context:quality-register@1.0.0`. */
  readonly contractRef: string;
  readonly scopeKey: string;
  readonly queryFingerprint: string;
};

/** The `integration_connections` rule that authorizes an app-mode write (S15-DR-017). */
export type ConnectionRuleRef = {
  readonly connectionId: PrefixedId<'ixn'>;
  readonly ruleKey: string;
};

/** One gateway call (S15 design §4.1). The Forge transport maps its context to the same type. */
export type GatewayCall = {
  readonly ctx: TrustedContext;
  readonly operationClass: GatewayOperationClass;
  readonly as: GatewayMode;
  /** Defaults to now + 10 s for interactive calls and now + 20 s for jobs; never later. */
  readonly deadlineAt?: Instant;
  /** Required for `CONTEXT_REFRESH_BACKGROUND`. */
  readonly registerScope?: RegisterScopeRef;
  /** Required for app-mode `WORK_ITEM_WRITE` and `STATUS_REFLECTION_WRITE`. */
  readonly workItemRule?: ConnectionRuleRef;
};

export type GatewayTransportKind = 'FORGE_FUNCTION' | 'FORGE_REMOTE';

/** Carried by every gateway result (S15-DR-028). */
export type GatewayMeta = {
  /** From the injected Clock. */
  readonly retrievedAt: Instant;
  readonly principalUsed: GatewayMode;
  readonly transport: GatewayTransportKind;
  readonly durationMs: number;
  /** `APP_SERVICE_PRINCIPAL` for app-mode results (D-11, S15-AC-005). */
  readonly accessContext: AccessContext;
};

/** Interactive calls get the short budget and inline retries; jobs get neither (S15-DR-021/022). */
export type CallProfile = 'INTERACTIVE' | 'JOB';

const PROFILE_BY_SURFACE: Readonly<Record<Surface, CallProfile>> = {
  UI_GLOBAL_PAGE: 'INTERACTIVE',
  UI_PROJECT_PAGE: 'INTERACTIVE',
  UI_ISSUE_PANEL: 'INTERACTIVE',
  UI_MACRO: 'INTERACTIVE',
  UI_ADMIN: 'INTERACTIVE',
  ROVO_ACTION: 'INTERACTIVE',
  MCP_TOOL: 'INTERACTIVE',
  PRODUCT_TRIGGER: 'JOB',
  LIFECYCLE: 'JOB',
  SCHEDULED: 'JOB',
  WORKER: 'JOB',
};

export function callProfile(ctx: Pick<TrustedContext, 'surface'>): CallProfile {
  return PROFILE_BY_SURFACE[ctx.surface];
}

export function accessContextFor(mode: GatewayMode): AccessContext {
  return mode === 'USER' ? 'INVOKING_USER' : 'APP_SERVICE_PRINCIPAL';
}
