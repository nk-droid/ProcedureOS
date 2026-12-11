import type { Story, StoryMeta } from '../../stories/csf.js';
import { PermissionDeniedState } from './PermissionDeniedState.js';
import type { PermissionDeniedStateProps } from './PermissionDeniedState.js';

const meta: StoryMeta<PermissionDeniedStateProps> = {
  title: 'State/PermissionDeniedState',
  component: PermissionDeniedState,
};
export default meta;

export const Default: Story<PermissionDeniedStateProps> = { name: 'Area denied', args: {} };

export const WithRole: Story<PermissionDeniedStateProps> = {
  name: 'Area denied, naming the role to ask for',
  args: { requiredRole: 'Organization admin' },
};
