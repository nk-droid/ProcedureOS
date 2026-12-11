import type { Story, StoryMeta } from '../../stories/csf.js';
import {
  ACTIVE_HOLDS,
  EXECUTION_HISTORICAL,
  NOW,
  NO_HOLDS,
  QUALIFICATION_HISTORICAL,
  QUALIFICATION_NORMAL,
} from '../../stories/fixtures.js';
import { ExecutionVsQualificationPanel } from './ExecutionVsQualificationPanel.js';
import type { ExecutionVsQualificationPanelProps } from './ExecutionVsQualificationPanel.js';

const meta: StoryMeta<ExecutionVsQualificationPanelProps> = {
  title: 'Qualification/ExecutionVsQualificationPanel',
  component: ExecutionVsQualificationPanel,
};
export default meta;

export const RunHistorical: Story<ExecutionVsQualificationPanelProps> = {
  name: 'Completed run, restricted qualification (RUN-HISTORICAL)',
  args: {
    execution: EXECUTION_HISTORICAL,
    qualification: QUALIFICATION_HISTORICAL,
    qualificationState: 'READY',
    holds: ACTIVE_HOLDS,
    now: NOW,
  },
};

export const QualificationFailed: Story<ExecutionVsQualificationPanelProps> = {
  name: 'Completed run, qualification region failed (S17-AC-009)',
  args: {
    execution: EXECUTION_HISTORICAL,
    qualification: null,
    qualificationState: 'ERROR',
    holds: NO_HOLDS,
    now: NOW,
  },
};

export const Qualified: Story<ExecutionVsQualificationPanelProps> = {
  name: 'Completed run, fully qualified',
  args: {
    execution: { ...EXECUTION_HISTORICAL, dataOrigin: 'LIVE' },
    qualification: QUALIFICATION_NORMAL,
    qualificationState: 'READY',
    holds: NO_HOLDS,
    now: NOW,
    headingLevel: 3,
  },
};
