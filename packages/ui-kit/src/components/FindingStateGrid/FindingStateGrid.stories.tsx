import type { Story, StoryMeta } from '../../stories/csf.js';
import { FINDING_CAPA_88, FINDING_NCR_204 } from '../../stories/fixtures.js';
import { FindingStateGrid } from './FindingStateGrid.js';
import type { FindingStateGridProps } from './FindingStateGrid.js';

const meta: StoryMeta<FindingStateGridProps> = {
  title: 'Qualification/FindingStateGrid',
  component: FindingStateGrid,
};
export default meta;

export const Dispositioned: Story<FindingStateGridProps> = {
  name: 'Dispositioned, corrective action in progress (NCR-204)',
  args: { finding: FINDING_NCR_204 },
};

export const ClosedPendingVerification: Story<FindingStateGridProps> = {
  name: 'Closed with Jira done, effectiveness pending (CAPA-88)',
  args: { finding: FINDING_CAPA_88 },
};

export const Unresolved: Story<FindingStateGridProps> = {
  name: 'Applicability unresolved, no source key',
  args: {
    finding: {
      findingId: 'qfd_unresolved',
      disposition: 'OPEN',
      containment: 'NOT_STARTED',
      correctiveAction: 'NOT_STARTED',
      effectiveness: 'NOT_REQUIRED',
      applicability: 'UNRESOLVED',
    },
  },
};
