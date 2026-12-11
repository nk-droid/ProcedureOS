import type { Story, StoryMeta } from '../../stories/csf.js';
import { JiraStatusNote } from './JiraStatusNote.js';
import type { JiraStatusNoteProps } from './JiraStatusNote.js';

const meta: StoryMeta<JiraStatusNoteProps> = {
  title: 'Qualification/JiraStatusNote',
  component: JiraStatusNote,
};
export default meta;

export const Done: Story<JiraStatusNoteProps> = {
  name: 'Jira issue done (still neutral)',
  args: { issueKey: 'QA-88', statusName: 'Done', statusCategory: 'DONE' },
};

export const InProgress: Story<JiraStatusNoteProps> = {
  name: 'Jira issue in progress',
  args: { issueKey: 'QA-91', statusName: 'In Progress', statusCategory: 'IN_PROGRESS' },
};
