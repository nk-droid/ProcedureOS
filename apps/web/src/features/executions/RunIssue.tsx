import { useIssueKey } from '../../app/ui/useIssueKey.js';

/** The key of the issue a run was started from, so runs of one procedure can be told apart. */
export function RunIssue({ issueId }: { issueId: string }): React.JSX.Element | null {
  const { key } = useIssueKey(issueId);
  return key === undefined ? null : <span className="pos-code">{key}</span>;
}
