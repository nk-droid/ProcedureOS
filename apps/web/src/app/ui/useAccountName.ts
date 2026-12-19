import { useQuery } from '@tanstack/react-query';
import { getJiraDisplayName } from '../bridge/forge.js';
import { posKeys } from '../query/keys.js';
import type { PosQueryData } from '../query/usePosQuery.js';

/** Account IDs of the sample workspace's fictional people; no Atlassian account ID has this prefix. */
const SAMPLE_ACCOUNT_PREFIX = 'sample:';
/** The internal account that fills a sample workspace; not a persona, so the server lists no name. */
const SAMPLE_ADMIN = { key: 'admin', name: 'Sample administrator' } as const;

/**
 * The name of a sample account, from the personas the sample bar already loaded; `undefined` until
 * they are there. It only reads the cache: Jira does not know these people and is never asked.
 */
function useSampleDisplayName(key: string | null): string | null | undefined {
  const workspace = useQuery<PosQueryData<'getSampleWorkspace'>>({
    queryKey: posKeys.query('getSampleWorkspace', {}),
    enabled: false,
  });
  if (key === null) return null;
  if (key === SAMPLE_ADMIN.key) return SAMPLE_ADMIN.name;
  if (workspace.data === undefined) return undefined;
  return workspace.data.result.personas.find((p) => p.key === key)?.displayName ?? null;
}

/**
 * The display name of an account: `undefined` while the lookup runs, `null` when there is none
 * (outside Jira, or no permission to browse users). Names come from Jira and are cached for the
 * session, one lookup per account; the fictional people of the sample workspace have their own.
 */
export function useAccountDisplayName(accountId: string): string | null | undefined {
  const sampleKey = accountId.startsWith(SAMPLE_ACCOUNT_PREFIX)
    ? accountId.slice(SAMPLE_ACCOUNT_PREFIX.length)
    : null;
  const sampleName = useSampleDisplayName(sampleKey);
  const name = useQuery({
    queryKey: ['jira-user', accountId] as const,
    queryFn: async () => (await getJiraDisplayName(accountId)) ?? null,
    enabled: sampleKey === null,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  if (sampleKey !== null) return sampleName;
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
