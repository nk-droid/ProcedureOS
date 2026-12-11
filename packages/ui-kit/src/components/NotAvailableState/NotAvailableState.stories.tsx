import type { Story, StoryMeta } from '../../stories/csf.js';
import { NotAvailableState } from './NotAvailableState.js';
import type { NotAvailableStateProps } from './NotAvailableState.js';

const meta: StoryMeta<NotAvailableStateProps> = {
  title: 'State/NotAvailableState',
  component: NotAvailableState,
};
export default meta;

export const Default: Story<NotAvailableStateProps> = {
  name: 'Missing or hidden resource (same copy for both)',
  args: {},
};

export const Page: Story<NotAvailableStateProps> = {
  name: 'Whole page not available',
  args: { headingLevel: 1 },
};
