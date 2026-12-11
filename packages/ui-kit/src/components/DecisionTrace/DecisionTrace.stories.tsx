import type { Story, StoryMeta } from '../../stories/csf.js';
import {
  EXPLANATION_ALL_RESTRICTED,
  EXPLANATION_FULL,
  EXPLANATION_PARTIAL,
} from '../../stories/traceFixtures.js';
import { DecisionTrace } from './DecisionTrace.js';
import type { DecisionTraceProps } from './DecisionTrace.js';

const meta: StoryMeta<DecisionTraceProps> = {
  title: 'Trace/DecisionTrace',
  component: DecisionTrace,
};
export default meta;

const onNavigate = (): void => undefined;

export const Permitted: Story<DecisionTraceProps> = {
  name: 'Full chain (F-ADVERSE)',
  args: { explanation: EXPLANATION_FULL, onNavigate },
};

export const Collapsed: Story<DecisionTraceProps> = {
  name: 'Collapsed to the decision',
  args: { explanation: EXPLANATION_FULL, defaultExpandedDepth: 0, onNavigate },
};

export const RestrictedAndUnknown: Story<DecisionTraceProps> = {
  name: 'Restricted fact and unknown fact (F-UNKNOWN)',
  args: { explanation: EXPLANATION_PARTIAL, onNavigate },
};

export const NothingPermitted: Story<DecisionTraceProps> = {
  name: 'No permitted node',
  args: { explanation: EXPLANATION_ALL_RESTRICTED, onNavigate },
};
