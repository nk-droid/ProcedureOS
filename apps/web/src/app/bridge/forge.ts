import type * as Bridge from '@forge/bridge';

/**
 * The only module that loads `@forge/bridge` (S17-DR-003). The package connects to the Custom UI
 * host when it is evaluated and throws outside a Forge iframe, so it is imported lazily: a failure
 * becomes a `BridgeUnavailableError` that the shell can render (or, in the local harness, replace
 * with fixtures) instead of a blank page.
 */
export type ForgeBridge = typeof Bridge;

export class BridgeUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The Forge Custom UI bridge is not available.', { cause });
    this.name = 'BridgeUnavailableError';
  }
}

let loading: Promise<ForgeBridge> | undefined;

export function loadForgeBridge(): Promise<ForgeBridge> {
  loading ??= import('@forge/bridge').catch((error: unknown) => {
    loading = undefined;
    throw new BridgeUnavailableError(error);
  });
  return loading;
}

/** The Forge view context [VERIFY: SPK-01 Q01] (fields read: extension.type, locale, timezone). */
export async function getForgeContext(): Promise<unknown> {
  const { view } = await loadForgeBridge();
  return view.getContext();
}

/**
 * Asks the Jira host to apply its colour theme (light or dark) to this frame: Forge sets
 * `data-color-mode` on `<html>`, and the bundled light and dark token themes follow it. Best
 * effort: outside Forge (tests, the local harness, the UI smoke) or on a host without theming the
 * page stays light. [VERIFY: SPK-01] that `view.theme.enable()` only sets the attributes under
 * the Custom UI CSP (no injected inline style) and that Jira dark mode reaches the frame.
 */
export async function enableForgeTheme(): Promise<boolean> {
  try {
    const { view } = await loadForgeBridge();
    const theme = (view as { theme?: { enable?: () => Promise<unknown> } }).theme;
    if (typeof theme?.enable !== 'function') return false;
    await theme.enable();
    return true;
  } catch {
    return false;
  }
}

/** The parts of Forge's page history (history v4 API) the router uses. */
export type ForgeHistory = {
  readonly location: { readonly pathname: string; readonly search: string };
  push(path: string): void;
  replace(path: string): void;
  goBack(): void;
  listen(listener: () => void): () => void;
};

/**
 * Page history of the hosting Jira page, so reload, back and forward keep the in-app route
 * (S17-DR-016) [VERIFY: SPK-01 Q01]: availability per module type and the path format.
 */
export async function createForgeHistory(): Promise<ForgeHistory> {
  const { view } = await loadForgeBridge();
  return view.createHistory();
}

/** `jira:globalPage` module key in `apps/forge/manifest.yml`. */
export const WORKSPACE_MODULE_KEY = 'pos-workspace';

/**
 * Opens an in-app route on the global page from another surface (design §5.2): `module` target
 * with the route as `path` [VERIFY: SPK-01 Q01]. `newTab` uses `router.open`.
 */
export async function openWorkspaceRoute(route: string, newTab: boolean): Promise<void> {
  const { router } = await loadForgeBridge();
  const location = { target: 'module', moduleKey: WORKSPACE_MODULE_KEY, path: route } as const;
  await (newTab ? router.open(location) : router.navigate(location));
}

/**
 * The Jira display name of an account, read as the signed-in user (`read:jira-user`), so people
 * are shown by name rather than by account ID. `undefined` when Jira does not return one.
 */
export async function getJiraDisplayName(accountId: string): Promise<string | undefined> {
  const { requestJira } = await loadForgeBridge();
  const response = await requestJira(
    `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`,
    {
      headers: { Accept: 'application/json' },
    },
  );
  if (!response.ok) return undefined;
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('displayName' in body)) return undefined;
  const { displayName } = body;
  return typeof displayName === 'string' && displayName.trim() !== '' ? displayName : undefined;
}

/**
 * The key of a Jira issue (`QR-101`) from its numeric ID, read as the signed-in user
 * (`read:jira-work`), so a linked issue is shown by key. `undefined` when Jira does not return one.
 */
export async function getJiraIssueKey(issueId: string): Promise<string | undefined> {
  const { requestJira } = await loadForgeBridge();
  const response = await requestJira(
    `/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=summary`,
    { headers: { Accept: 'application/json' } },
  );
  if (!response.ok) return undefined;
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('key' in body)) return undefined;
  const { key } = body;
  return typeof key === 'string' && key.trim() !== '' ? key : undefined;
}

/** Opens a Jira issue in a new tab from the app [VERIFY: SPK-01 Q01]: `issue` router target. */
export async function openJiraIssue(issueKey: string): Promise<void> {
  const { router } = await loadForgeBridge();
  await router.open({ target: 'issue', issueKey });
}
