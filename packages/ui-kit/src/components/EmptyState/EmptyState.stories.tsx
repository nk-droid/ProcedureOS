import type { Story, StoryMeta } from '../../stories/csf.js';
import { EmptyState } from './EmptyState.js';
import type { EmptyStateProps } from './EmptyState.js';

const meta: StoryMeta<EmptyStateProps> = { title: 'State/EmptyState', component: EmptyState };
export default meta;

export const Default: Story<EmptyStateProps> = {
  name: 'Empty list',
  args: {
    title: 'No one has this role yet',
    description: 'People you assign to this role appear here.',
  },
};

export const WithAction: Story<EmptyStateProps> = {
  name: 'Empty list with the permitted action',
  args: {
    title: 'No procedures yet',
    description: 'Import a Confluence page to create the first procedure.',
    actions: (
      <button type="button" onClick={() => undefined}>
        Import a page
      </button>
    ),
  },
};
