import type { Story, StoryMeta } from '../../stories/csf.js';
import { LoadingState } from './LoadingState.js';
import type { LoadingStateProps } from './LoadingState.js';

const meta: StoryMeta<LoadingStateProps> = { title: 'State/LoadingState', component: LoadingState };
export default meta;

export const Default: Story<LoadingStateProps> = { name: 'Loading', args: {} };

export const Labelled: Story<LoadingStateProps> = {
  name: 'Loading with a region label and one row',
  args: { label: 'Loading tenant settings…', rows: 1 },
};
