import { useQuery } from '@tanstack/react-query';
import { getJiraDisplayName } from '../bridge/forge.js';

/**
 * The name to show for an Atlassian account: its Jira display name once Jira returns it, the
 * account ID until then or when the lookup fails (outside Jira, or no permission to browse users).
 * Names are cached for the session; one lookup per account.
 */
export function useAccountName(accountId: string): string {
  const name = useQuery({
    queryKey: ['jira-user', accountId] as const,
    queryFn: async () => (await getJiraDisplayName(accountId)) ?? null,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  return name.data ?? accountId;
}
