import type { AgentKind, AppPrincipalReason, Surface } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';

/**
 * What a Forge module key means (S02-DR-007, PA-S02-04): its surface and the kind of principal
 * that acts through it. Entries come from S15/S16 and the S01 global page; nothing about the
 * surface or principal kind is ever read from the request.
 */
export type SurfaceEntry =
  | { readonly moduleKey: string; readonly surface: Surface; readonly principal: 'USER' }
  | {
      readonly moduleKey: string;
      readonly surface: 'ROVO_ACTION' | 'MCP_TOOL';
      readonly principal: 'AGENT';
      readonly agent: AgentKind;
      readonly toolKey: string;
    }
  | {
      readonly moduleKey: string;
      readonly surface: Surface;
      readonly principal: 'APP';
      readonly appReason: AppPrincipalReason;
    };

const MODULE_KEY = /^[A-Za-z0-9_-]{1,100}$/;
const TOOL_KEY = /^[A-Za-z0-9_.:-]{1,100}$/;

/**
 * S01 global page (IF-02). The FIT is assumed to name the UI module, not the endpoint module it
 * calls through [VERIFY: SPK-01 Q01/Q04: `app.module.key` was not recorded in the 10 Dec run].
 */
export const S01_SURFACES: readonly SurfaceEntry[] = [
  { moduleKey: 'pos-workspace', surface: 'UI_GLOBAL_PAGE', principal: 'USER' },
  // `jira:issuePanel` (T15-027); the module key is the manifest's [VERIFY: SPK-01 Q01].
  { moduleKey: 'pos-issue-panel', surface: 'UI_ISSUE_PANEL', principal: 'USER' },
];

const AGENT_ACTIONS = [
  'explain-route',
  'open-obligations',
  'trace-clause',
  'sop-changes',
  'draft-from-sop',
] as const;

/**
 * Rovo agent and MCP surfaces (platform depth, #5). Each action has its own endpoint module in the
 * manifest (`<key>-ep`, Forge needs unique keys) and the docs do not say whether the invocation
 * token names the action or the endpoint [VERIFY: SPK-05], so both keys map to the same tool.
 * `guide` (the Rovo agent) and `mcp` may call any tool; the route checks the rest.
 */
export const AGENT_SURFACES: readonly SurfaceEntry[] = [
  ...AGENT_ACTIONS.flatMap((tool): SurfaceEntry[] =>
    [`pos-${tool}`, `pos-${tool}-ep`].map((moduleKey): SurfaceEntry => ({
      moduleKey,
      surface: 'ROVO_ACTION',
      principal: 'AGENT',
      agent: 'ROVO',
      toolKey: tool,
    })),
  ),
  {
    moduleKey: 'pos-guide',
    surface: 'ROVO_ACTION',
    principal: 'AGENT',
    agent: 'ROVO',
    toolKey: 'guide',
  },
  { moduleKey: 'pos-mcp', surface: 'MCP_TOOL', principal: 'AGENT', agent: 'MCP', toolKey: 'mcp' },
];

function invalid(entry: SurfaceEntry, why: string): KernelInvariantError {
  return new KernelInvariantError(
    'surface_registry.invalid_entry',
    `surface entry ${JSON.stringify(entry.moduleKey)}: ${why}`,
  );
}

export class SurfaceRegistry {
  readonly #entries = new Map<string, SurfaceEntry>();

  constructor(entries: readonly SurfaceEntry[] = []) {
    for (const entry of entries) this.register(entry);
  }

  register(entry: SurfaceEntry): void {
    if (!MODULE_KEY.test(entry.moduleKey)) throw invalid(entry, 'bad module key');
    if (entry.surface === 'WORKER') throw invalid(entry, 'WORKER is never an HTTP surface');
    if (entry.principal === 'AGENT' && !TOOL_KEY.test(entry.toolKey)) {
      throw invalid(entry, 'bad tool key');
    }
    if (entry.surface === 'LIFECYCLE' || entry.principal === 'APP') {
      const lifecycleReason = entry.principal === 'APP' && entry.appReason === 'LIFECYCLE';
      if ((entry.surface === 'LIFECYCLE') !== lifecycleReason) {
        throw invalid(entry, 'LIFECYCLE surface and APP reason LIFECYCLE go together');
      }
    }
    if (
      entry.principal !== 'AGENT' &&
      (entry.surface === 'ROVO_ACTION' || entry.surface === 'MCP_TOOL')
    ) {
      throw invalid(entry, 'agent surfaces need an AGENT principal');
    }
    if (this.#entries.has(entry.moduleKey)) {
      throw new KernelInvariantError(
        'surface_registry.duplicate_module',
        `module key ${JSON.stringify(entry.moduleKey)} is already registered`,
      );
    }
    this.#entries.set(entry.moduleKey, Object.freeze({ ...entry }));
  }

  lookup(moduleKey: string | null): SurfaceEntry | undefined {
    return moduleKey === null ? undefined : this.#entries.get(moduleKey);
  }

  entries(): readonly SurfaceEntry[] {
    return [...this.#entries.values()];
  }
}
