import { useIssueKey } from '../../app/ui/useIssueKey.js';

/** How evidence refers to a Jira issue: `jira:issue:<id>`. */
const ISSUE_REF = 'jira:issue:';
export const isIssueRef = (value: string): boolean => value.startsWith(ISSUE_REF);

/** A finding reference as the Jira issue key when Jira returns one, else the bare number. */
export function FindingRef({ reference }: { reference: string }): React.JSX.Element {
  const issueId = isIssueRef(reference) ? reference.slice(ISSUE_REF.length) : reference;
  const { key } = useIssueKey(issueId);
  return <span className="pos-finding-card__ref">{key ?? `#${issueId}`}</span>;
}
