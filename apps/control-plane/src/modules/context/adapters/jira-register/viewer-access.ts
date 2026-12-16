import type { CanonicalKey, TrustedContext } from '@procedureos/contracts';
import type { JiraPrincipal, JiraRegisterPort } from '../../ports/jira-register.port.js';
import type {
  ViewerAccess,
  ViewerObject,
  ViewerVisibility,
} from '../../ports/viewer-access.port.js';

/** Keys per gateway call (design §5.8). */
const BATCH = 50;
const ISSUE_KEY = /^jira:issue:(\d{1,20})$/;

function viewerOf(ctx: TrustedContext): JiraPrincipal | null {
  const p = ctx.principal;
  return p.type === 'USER' || p.type === 'AGENT_ON_BEHALF_OF_USER'
    ? { kind: 'USER', accountId: p.accountId, accessContext: 'INVOKING_USER' }
    : null;
}

/**
 * The viewer re-check over the Jira gateway, as the viewer: Browse on every bound project at
 * source level, a direct read per issue at object level. Anything not a Jira issue, any principal
 * that is not a user, and any failed check is never visible (fail closed). No cache: every call
 * reflects the viewer's current access (S05-AC-033).
 */
export class JiraViewerAccess implements ViewerAccess {
  readonly #port: JiraRegisterPort;

  constructor(port: JiraRegisterPort) {
    this.#port = port;
  }

  async sources(
    ctx: TrustedContext,
    sources: readonly { readonly sourceKey: string; readonly projectIds: readonly string[] }[],
  ): Promise<Readonly<Record<string, ViewerVisibility>>> {
    const viewer = viewerOf(ctx);
    const projects = [...new Set(sources.flatMap((s) => s.projectIds))].sort();
    let browse: Readonly<Record<string, boolean>> | null = null;
    if (viewer !== null && projects.length > 0) {
      try {
        browse = await this.#port.myPermissions(viewer, projects, ['BROWSE_PROJECTS']);
      } catch {
        browse = null;
      }
    }
    const result: Record<string, ViewerVisibility> = {};
    for (const s of sources) {
      if (viewer === null || s.projectIds.length === 0) result[s.sourceKey] = 'HIDDEN';
      else if (browse === null) result[s.sourceKey] = 'UNAVAILABLE';
      else
        result[s.sourceKey] = s.projectIds.every((id) => browse[id] === true)
          ? 'VISIBLE'
          : 'HIDDEN';
    }
    return result;
  }

  async objects(
    ctx: TrustedContext,
    objectKeys: readonly CanonicalKey[],
  ): Promise<Readonly<Record<string, ViewerObject>>> {
    const viewer = viewerOf(ctx);
    const result: Record<string, ViewerObject> = {};
    const issues = new Map<string, string>();
    for (const key of new Set(objectKeys)) {
      const id = ISSUE_KEY.exec(key)?.[1];
      if (viewer === null || id === undefined) result[key] = { visibility: 'HIDDEN' };
      else issues.set(id, key);
    }
    const ids = [...issues.keys()].sort((a, b) => Number(a) - Number(b));
    for (let i = 0; i < ids.length && viewer !== null; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      try {
        const read = await this.#port.readIssues(viewer, batch);
        const found = new Map(read.map((r) => [r.issueId, r]));
        for (const id of batch) {
          const r = found.get(id);
          const key = issues.get(id) ?? '';
          if (r?.result !== 'FOUND' || r.issue === undefined) {
            result[key] = { visibility: 'HIDDEN' };
            continue;
          }
          const summary = r.issue.fields['summary'];
          result[key] = {
            visibility: 'VISIBLE',
            displayKey: r.issue.key,
            ...(typeof summary === 'string' ? { title: summary.slice(0, 1024) } : {}),
          };
        }
      } catch {
        for (const id of batch) result[issues.get(id) ?? ''] = { visibility: 'UNAVAILABLE' };
      }
    }
    return result;
  }
}
