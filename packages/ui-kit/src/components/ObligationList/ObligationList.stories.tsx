import type { Story, StoryMeta } from '../../stories/csf.js';
import { OBLIGATION_ACTIVATED, OBLIGATION_GATE } from '../../stories/traceFixtures.js';
import { ObligationList } from './ObligationList.js';
import type { ObligationListProps } from './ObligationList.js';

const meta: StoryMeta<ObligationListProps> = {
  title: 'Trace/ObligationList',
  component: ObligationList,
};
export default meta;

export const GateAndCondition: Story<ObligationListProps> = {
  name: 'Execution gate and context-activated condition',
  args: { obligations: [OBLIGATION_ACTIVATED, OBLIGATION_GATE], state: 'READY' },
};

export const WithoutSource: Story<ObligationListProps> = {
  name: 'Sources hidden',
  args: { obligations: [OBLIGATION_ACTIVATED], showSource: false },
};

export const NoneRecorded: Story<ObligationListProps> = {
  name: 'None recorded (loaded)',
  args: { obligations: [], state: 'EMPTY' },
};

export const Loading: Story<ObligationListProps> = {
  name: 'Loading',
  args: { obligations: [], state: 'LOADING' },
};

export const Failed: Story<ObligationListProps> = {
  name: 'Failed to load',
  args: { obligations: [], state: 'ERROR' },
};
