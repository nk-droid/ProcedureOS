import type { Story, StoryMeta } from '../../stories/csf.js';
import { RESTRICTION_INSPECTION, RESTRICTION_VOLUME } from '../../stories/fixtures.js';
import { RestrictionList } from './RestrictionList.js';
import type { RestrictionListProps } from './RestrictionList.js';

const meta: StoryMeta<RestrictionListProps> = {
  title: 'Qualification/RestrictionList',
  component: RestrictionList,
};
export default meta;

export const Restricted: Story<RestrictionListProps> = {
  name: 'Restrictions (F-ADVERSE)',
  args: { restrictions: [RESTRICTION_VOLUME, RESTRICTION_INSPECTION], state: 'READY' },
};

export const NoneRecorded: Story<RestrictionListProps> = {
  name: 'None recorded (loaded)',
  args: { restrictions: [], state: 'EMPTY' },
};

export const Loading: Story<RestrictionListProps> = {
  name: 'Loading',
  args: { restrictions: [], state: 'LOADING' },
};

export const Failed: Story<RestrictionListProps> = {
  name: 'Failed to load',
  args: { restrictions: [], state: 'ERROR' },
};
