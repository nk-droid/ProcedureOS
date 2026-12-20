import { useQuery } from '@tanstack/react-query';
import { getJiraIssueKey } from '../bridge/forge.js';
import { sampleIssueKey } from '../sample/sampleExamples.js';
import { useSampleState } from '../sample/useSample.js';

export type IssueKey = {
  /** `QR-101`; `undefined` while Jira answers, or when it returns none. */
  readonly key: string | undefined;
  /** The issue exists in the person's Jira, so it can be opened there. */
  readonly opens: boolean;
};

/**
 * The key of the Jira issue with this ID, read once per issue as the signed-in user. The sample
 * workspace's issues are made up: their IDs may belong to other, real issues of the site, so Jira
 * is never asked for them.
 */
export function useIssueKey(issueId: string): IssueKey {
  const sample = useSampleState().mode === 'sample';
  const key = useQuery({
    queryKey: ['jira-issue-key', issueId] as const,
    queryFn: async () => (await getJiraIssueKey(issueId)) ?? null,
    enabled: !sample,
    staleTime: Infinity,
    retry: false,
  });
  if (sample) return { key: sampleIssueKey(issueId), opens: false };
  const found = key.data ?? undefined;
  return { key: found, opens: found !== undefined };
}
