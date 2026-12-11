import type { Story, StoryMeta } from '../../stories/csf.js';
import { StatusBadge } from './StatusBadge.js';
import type { StatusBadgeProps } from './StatusBadge.js';

const meta: StoryMeta<StatusBadgeProps> = { title: 'Status/StatusBadge', component: StatusBadge };
export default meta;

export const ExecutionCompleted: Story<StatusBadgeProps> = {
  name: 'Execution completed (neutral, DEM-011)',
  args: { domain: 'execution', value: 'COMPLETED' },
};

export const ExecutionCompletedWithException: Story<StatusBadgeProps> = {
  name: 'Execution completed with exception',
  args: { domain: 'execution', value: 'COMPLETED_WITH_EXCEPTION' },
};

export const StepBlocked: Story<StatusBadgeProps> = {
  name: 'Step blocked',
  args: { domain: 'step', value: 'BLOCKED' },
};

export const DispositionRestricted: Story<StatusBadgeProps> = {
  name: 'Disposition qualified with restrictions',
  args: { domain: 'disposition', value: 'QUALIFIED_WITH_RESTRICTIONS' },
};

export const EvidenceAccepted: Story<StatusBadgeProps> = {
  name: 'Evidence accepted (bold)',
  args: { domain: 'evidenceAcceptance', value: 'ACCEPTED', emphasis: 'bold' },
};

export const CoverageAccessLimited: Story<StatusBadgeProps> = {
  name: 'Coverage access limited (small)',
  args: { domain: 'coverage', value: 'ACCESS_LIMITED', size: 'small' },
};

export const Unrecognized: Story<StatusBadgeProps> = {
  name: 'Unrecognized value from a newer server (E-21)',
  args: { domain: 'execution', value: 'ARCHIVED_IN_FUTURE' },
};
