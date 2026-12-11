import { parseDeepLink } from '@procedureos/contracts';
import { openWorkspaceRoute } from '../bridge/forge.js';

/**
 * Opens a deep link on the global page from a contextual surface (S17-DR-015, design §5.2). The
 * link is validated first so a malformed route never leaves the panel. Back from the global page
 * returns to the previous Jira page via the host history [VERIFY: SPK-01 Q01].
 */
export async function openInWorkspace(
  route: string,
  options: { readonly newTab?: boolean } = {},
): Promise<void> {
  if (parseDeepLink(route) === null) throw new RangeError(`Not a ProcedureOS route: ${route}`);
  await openWorkspaceRoute(route, options.newTab === true);
}
