import { useQuery } from '@tanstack/react-query';
import { getJiraDisplayName } from '../bridge/forge.js';

/**
 * The Jira display name of an account: `undefined` while the lookup runs, `null` when Jira returns
 * none (outside Jira, or no permission to browse users). Names are cached for the session; one
 * lookup per account.
 */
export function useAccountDisplayName(accountId: string): string | null | undefined {
  const name = useQuery({
    queryKey: ['jira-user', accountId] as const,
    queryFn: async () => (await getJiraDisplayName(accountId)) ?? null,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  if (name.isPending) return undefined;
  return name.data ?? null;
}

/**
 * The name to show for an Atlassian account: its Jira display name once Jira returns it, an
 * ellipsis while the lookup runs (so the raw account ID never flashes on screen), and the account
 * ID only when the lookup fails.
 */
export function useAccountName(accountId: string): string {
  const name = useAccountDisplayName(accountId);
  if (name === undefined) return '…';
  return name ?? accountId;
}
