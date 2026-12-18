import {
  LoadSampleWorkspacePayload,
  PublishSampleSopRevisionPayload,
  PublishSampleSopRevisionResult,
  ResetSampleWorkspacePayload,
  SampleWorkspaceLoadResult,
} from '@procedureos/contracts';
import type {
  PublishSampleSopRevisionResult as PublishResult,
  SampleWorkspaceLoadResult as LoadResult,
  TenantId,
} from '@procedureos/contracts';
import { AUTHENTICATED_ONLY, DomainRejection, defineCommand } from '@procedureos/kernel';
import type { HandlerContext, HandlerResult } from '@procedureos/kernel';
import type { IdentityDirectory } from '../../../iam/index.js';
import { provisionSampleTenant, readTenantKind } from '../../../tenancy/index.js';
import {
  pointAtLoading,
  readPointer,
  readState,
  updateState,
} from '../../infra/sample-repository.js';

/** A load older than this without finishing is taken as failed, so it can be loaded again. */
export const SAMPLE_LOAD_STALE_MS = 120_000;

export const SAMPLE_WORKSPACE_AGGREGATE = 'sample_workspace';

export type SampleWorkspaceCommandDeps = {
  /** The caller's standing: only an active Atlassian account can load a sample workspace. */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
};

const refused = (code: 'FORBIDDEN' | 'PRECONDITION_FAILED', reason: string) =>
  new DomainRejection(code, { reason });

/** The live caller, refused in a sample workspace (personas never manage sample workspaces). */
async function liveCaller(ctx: HandlerContext, deps: SampleWorkspaceCommandDeps): Promise<string> {
  const { trusted } = ctx;
  if (trusted.workspace !== 'LIVE') throw refused('PRECONDITION_FAILED', 'SAMPLE_WORKSPACE_ACTIVE');
  if (trusted.principal.type !== 'USER') throw refused('FORBIDDEN', 'NOT_A_USER');
  const tenant = await readTenantKind(ctx.tx, trusted.tenantId, { lock: true });
  if (tenant?.kind !== 'LIVE') throw refused('PRECONDITION_FAILED', 'NOT_A_LIVE_TENANT');
  let entry;
  try {
    entry = await deps.directory.lookup(ctx.tx, trusted, trusted.principal.accountId);
  } catch {
    throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'DIRECTORY_UNAVAILABLE' });
  }
  if (entry?.standing.status !== 'ACTIVE' || entry.standing.accountType !== 'atlassian') {
    throw refused('FORBIDDEN', 'PRINCIPAL_INACTIVE');
  }
  return trusted.principal.accountId;
}

/**
 * Provisions a fresh sample tenant and points the live tenant at it, `LOADING`. The loader fills
 * it after the command commits (`composeSampleWorkspace`), then marks it `READY`.
 */
async function startLoading(
  ctx: HandlerContext,
  deps: SampleWorkspaceCommandDeps,
  mode: 'LOAD' | 'RESET',
): Promise<HandlerResult<LoadResult>> {
  const accountId = await liveCaller(ctx, deps);
  const tenantId = ctx.trusted.tenantId;
  const current = await readPointer(ctx.tx, tenantId, { lock: true });
  const loading =
    current?.status === 'LOADING' &&
    Date.parse(ctx.now) - Date.parse(current.updatedAt) < SAMPLE_LOAD_STALE_MS;
  if (current !== null && loading) {
    if (mode === 'RESET') throw refused('PRECONDITION_FAILED', 'SAMPLE_WORKSPACE_LOADING');
    return unchanged(tenantId, current.sampleTenantId, 'LOADING', current.revision);
  }
  if (current?.status === 'READY' && mode === 'LOAD') {
    return unchanged(tenantId, current.sampleTenantId, 'READY', current.revision);
  }
  const sampleTenantId: TenantId = ctx.ids.nextAt('tnt', ctx.now);
  await provisionSampleTenant(ctx.tx, {
    tenantId: sampleTenantId,
    cloudId: `sample-${sampleTenantId.slice(4).toLowerCase()}`,
  });
  await pointAtLoading(ctx.tx, {
    tenantId,
    sampleTenantId,
    loadedBy: accountId,
    previous: current,
    now: ctx.now,
  });
  return {
    result: { status: 'LOADING', sampleTenantId, created: true },
    revisions: { [`${SAMPLE_WORKSPACE_AGGREGATE}:${tenantId}`]: (current?.revision ?? 0) + 1 },
  };
}

function unchanged(
  tenantId: TenantId,
  sampleTenantId: TenantId,
  status: 'LOADING' | 'READY',
  revision: number,
): HandlerResult<LoadResult> {
  return {
    result: { status, sampleTenantId, created: false },
    revisions: { [`${SAMPLE_WORKSPACE_AGGREGATE}:${tenantId}`]: revision },
  };
}

/**
 * `loadSampleWorkspace` (judge path A1): creates the caller's tenant's sample workspace, once.
 * Any active user who can open the app may load it; it changes nothing in the live tenant but the
 * pointer, so it needs no permission (`AUTHENTICATED_ONLY`, a kernel registration). Idempotent: a
 * ready or loading workspace is returned as it is.
 */
export function loadSampleWorkspaceCommand(deps: SampleWorkspaceCommandDeps) {
  return defineCommand({
    name: 'loadSampleWorkspace',
    payload: LoadSampleWorkspacePayload,
    result: SampleWorkspaceLoadResult,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],
    handler: (ctx) => startLoading(ctx, deps, 'LOAD'),
  });
}

/**
 * `resetSampleWorkspace` (judge path A1): a fresh sample workspace replaces the current one, which
 * is suspended, not deleted (pos_app has no DELETE). Refused while a load is running.
 */
export function resetSampleWorkspaceCommand(deps: SampleWorkspaceCommandDeps) {
  return defineCommand({
    name: 'resetSampleWorkspace',
    payload: ResetSampleWorkspacePayload,
    result: SampleWorkspaceLoadResult,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],
    handler: (ctx) => startLoading(ctx, deps, 'RESET'),
  });
}

/**
 * `publishSampleSopRevision` (judge path A1/A3 step 5): the fixture SOP's next page version, v1.1,
 * becomes current, as if its owner had edited the page; importing it then shows the drift. Sample
 * workspaces only; any persona may do it. Idempotent.
 */
export function publishSampleSopRevisionCommand() {
  return defineCommand({
    name: 'publishSampleSopRevision',
    payload: PublishSampleSopRevisionPayload,
    result: PublishSampleSopRevisionResult,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],
    async handler(ctx): Promise<HandlerResult<PublishResult>> {
      const { trusted } = ctx;
      if (trusted.workspace !== 'SAMPLE') {
        throw refused('PRECONDITION_FAILED', 'SAMPLE_WORKSPACE_REQUIRED');
      }
      const state = await readState(ctx.tx, trusted.tenantId, { lock: true });
      if (state === null) throw refused('PRECONDITION_FAILED', 'SAMPLE_WORKSPACE_NOT_READY');
      const key = `${SAMPLE_WORKSPACE_AGGREGATE}:${trusted.tenantId}`;
      if (state.sopPageVersion === 2) {
        return {
          result: { sopPageVersion: 2, changed: false },
          revisions: { [key]: state.revision },
        };
      }
      await updateState(ctx.tx, trusted.tenantId, state, { sopPageVersion: 2 }, ctx.now);
      return {
        result: { sopPageVersion: 2, changed: true },
        revisions: { [key]: state.revision + 1 },
      };
    },
  });
}
