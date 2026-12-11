import type { Story, StoryMeta } from '../../stories/csf.js';
import { ErrorState } from './ErrorState.js';
import type { ErrorStateProps } from './ErrorState.js';

const meta: StoryMeta<ErrorStateProps> = { title: 'State/ErrorState', component: ErrorState };
export default meta;

export const LoadFailed: Story<ErrorStateProps> = {
  name: 'Load failed, with retry and correlation ID',
  args: {
    message: 'A service ProcedureOS depends on is unavailable. Try again shortly.',
    correlationId: 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M',
    onRetry: () => undefined,
  },
};

export const ActionRefused: Story<ErrorStateProps> = {
  name: 'Action refused, announced',
  args: {
    title: 'This action is not allowed',
    message:
      'This is the last active administrator. Assign another administrator before removing this one.',
    tone: 'warning',
    announce: true,
  },
};

export const Retrying: Story<ErrorStateProps> = {
  name: 'Retrying',
  args: {
    message: 'The control plane could not be reached.',
    onRetry: () => undefined,
    retrying: true,
  },
};
