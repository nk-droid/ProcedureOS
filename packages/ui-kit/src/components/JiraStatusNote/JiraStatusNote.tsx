import { useUiKitText } from '../../i18n/useUiKitText.js';
import type { JiraIssueStatusView } from '../../views/qualification.js';
import { InlineMessage } from '../internal/InlineMessage.js';

export type JiraStatusNoteProps = JiraIssueStatusView;

/**
 * Jira status as a separately labelled work-tracking field (S17-DR-035, RUN-015). Always neutral:
 * a Jira "Done" never reads as a completed ProcedureOS control.
 */
export function JiraStatusNote({
  issueKey,
  statusName,
  statusCategory,
}: JiraStatusNoteProps): React.JSX.Element {
  const { t } = useUiKitText();
  return (
    <div data-testid="pos-jira-status-note" data-pos-jira-category={statusCategory}>
      <InlineMessage tone="neutral" icon="information">
        {t('pos.integration.jiraStatusNote', { issueKey, status: statusName })}
      </InlineMessage>
    </div>
  );
}
