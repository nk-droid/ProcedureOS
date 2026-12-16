import type { Surface } from '@procedureos/contracts';

/** The four Custom UI entries (S17-DR-001); each builds to `apps/forge/static/<entry>/`. */
export const ENTRIES = ['workspace', 'issue-panel', 'macro', 'admin'] as const;
export type Entry = (typeof ENTRIES)[number];

export type UiSurface = Extract<Surface, `UI_${string}`>;

/**
 * Forge view context `extension.type` → surface (S17-DR-002) [VERIFY: SPK-01 Q01]: only
 * `jira:globalPage` has been observed live; the other module type names follow the Forge manifest
 * reference and are confirmed when S15 adds those modules.
 */
const MODULE_SURFACES: Readonly<Record<string, UiSurface>> = Object.freeze({
  'jira:globalPage': 'UI_GLOBAL_PAGE',
  'jira:projectPage': 'UI_PROJECT_PAGE',
  'jira:issuePanel': 'UI_ISSUE_PANEL',
  macro: 'UI_MACRO',
  'confluence:macro': 'UI_MACRO',
  'jira:adminPage': 'UI_ADMIN',
});

/** Surfaces each entry may mount on; the project page reuses the workspace bundle (DD-17-01). */
export const ENTRY_SURFACES: Readonly<Record<Entry, readonly UiSurface[]>> = Object.freeze({
  workspace: ['UI_GLOBAL_PAGE', 'UI_PROJECT_PAGE'],
  'issue-panel': ['UI_ISSUE_PANEL'],
  macro: ['UI_MACRO'],
  admin: ['UI_ADMIN'],
});

/** The Jira issue an issue panel is open on, from the Forge view context. */
export type IssueRef = { readonly id: string; readonly key?: string };

export type SurfaceResolution =
  | {
      readonly ok: true;
      readonly surface: UiSurface;
      readonly projectKey?: string;
      readonly issue?: IssueRef;
    }
  | { readonly ok: false; readonly reason: 'UNKNOWN_MODULE' | 'WRONG_ENTRY' };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The module type from a Forge view context, or `undefined` when absent or malformed. */
export function moduleTypeOf(context: unknown): string | undefined {
  if (!isRecord(context) || !isRecord(context['extension'])) return undefined;
  const type = context['extension']['type'];
  return typeof type === 'string' ? type : undefined;
}

function projectKeyOf(context: unknown): string | undefined {
  if (!isRecord(context) || !isRecord(context['extension'])) return undefined;
  const project = context['extension']['project'];
  if (!isRecord(project)) return undefined;
  const key = project['key'];
  return typeof key === 'string' ? key : undefined;
}

const ISSUE_ID = /^[0-9]{1,20}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,99}-[0-9]{1,20}$/;

/**
 * The issue of a `jira:issuePanel` view context (`extension.issue.id` and `.key`) [VERIFY: SPK-01
 * Q01]. Display and lookup only: the control plane never takes an issue ID as proof, it filters
 * what the viewer may read and checks Jira browse access before it links (T15-020). A malformed
 * ID is no issue.
 */
function issueOf(context: unknown): IssueRef | undefined {
  if (!isRecord(context) || !isRecord(context['extension'])) return undefined;
  const issue = context['extension']['issue'];
  if (!isRecord(issue)) return undefined;
  const id = issue['id'];
  const key = issue['key'];
  const idText = typeof id === 'number' ? String(id) : id;
  if (typeof idText !== 'string' || !ISSUE_ID.test(idText)) return undefined;
  return typeof key === 'string' && ISSUE_KEY.test(key) ? { id: idText, key } : { id: idText };
}

/**
 * Resolves the surface an entry runs on. An unknown module type, or a surface the entry does not
 * serve, is unsupported: the entry renders `pos.shell.unsupportedSurface` (S17-DR-002). The
 * project key is passed through unvalidated; routing validates it (`/project/:projectKey`).
 */
export function resolveSurface(entry: Entry, context: unknown): SurfaceResolution {
  const type = moduleTypeOf(context);
  const surface = type === undefined ? undefined : MODULE_SURFACES[type];
  if (surface === undefined) return { ok: false, reason: 'UNKNOWN_MODULE' };
  if (!ENTRY_SURFACES[entry].includes(surface)) return { ok: false, reason: 'WRONG_ENTRY' };
  if (surface === 'UI_ISSUE_PANEL') {
    const issue = issueOf(context);
    return issue === undefined ? { ok: true, surface } : { ok: true, surface, issue };
  }
  if (surface !== 'UI_PROJECT_PAGE') return { ok: true, surface };
  const projectKey = projectKeyOf(context);
  return projectKey === undefined ? { ok: true, surface } : { ok: true, surface, projectKey };
}
