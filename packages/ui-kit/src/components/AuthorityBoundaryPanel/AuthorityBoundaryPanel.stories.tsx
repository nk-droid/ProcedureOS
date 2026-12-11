import type { Story, StoryMeta } from '../../stories/csf.js';
import {
  EXTERNAL_ACKNOWLEDGED,
  EXTERNAL_FAILED,
  EXTERNAL_PENDING,
  EXTERNAL_UNKNOWN_REFERENCE,
} from '../../stories/fixtures.js';
import { AuthorityBoundaryPanel } from './AuthorityBoundaryPanel.js';
import type { AuthorityBoundaryPanelProps } from './AuthorityBoundaryPanel.js';

const meta: StoryMeta<AuthorityBoundaryPanelProps> = {
  title: 'Qualification/AuthorityBoundaryPanel',
  component: AuthorityBoundaryPanel,
};
export default meta;

export const InternalOnly: Story<AuthorityBoundaryPanelProps> = {
  name: 'Internal record only',
  args: { authority: 'INTERNAL_RECORD' },
};

export const ExternalPending: Story<AuthorityBoundaryPanelProps> = {
  name: 'Awaiting external confirmation',
  args: { authority: 'EXTERNAL_SYSTEM', external: EXTERNAL_PENDING },
};

export const ExternalAcknowledged: Story<AuthorityBoundaryPanelProps> = {
  name: 'Confirmed by the external system',
  args: { authority: 'EXTERNAL_SYSTEM', external: EXTERNAL_ACKNOWLEDGED },
};

export const ExternalFailed: Story<AuthorityBoundaryPanelProps> = {
  name: 'External application failed',
  args: { authority: 'EXTERNAL_SYSTEM', external: EXTERNAL_FAILED },
};

export const ReferenceAdapterUnknown: Story<AuthorityBoundaryPanelProps> = {
  name: 'External result unknown on the reference adapter',
  args: { authority: 'EXTERNAL_SYSTEM', external: EXTERNAL_UNKNOWN_REFERENCE },
};

export const NotApplicable: Story<AuthorityBoundaryPanelProps> = {
  name: 'No external application configured',
  args: {
    authority: 'EXTERNAL_SYSTEM',
    external: { status: 'NOT_APPLICABLE', targetSystemLabel: 'None', isReferenceAdapter: false },
  },
};
