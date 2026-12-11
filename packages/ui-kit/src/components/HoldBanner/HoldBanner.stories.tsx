import type { Story, StoryMeta } from '../../stories/csf.js';
import { HOLD_CHANGE_REVIEW } from '../../stories/fixtures.js';
import { HoldBanner } from './HoldBanner.js';
import type { HoldBannerProps } from './HoldBanner.js';

const meta: StoryMeta<HoldBannerProps> = {
  title: 'Qualification/HoldBanner',
  component: HoldBanner,
};
export default meta;

export const ActiveHold: Story<HoldBannerProps> = {
  name: 'Active hold from a change review',
  args: { holds: [HOLD_CHANGE_REVIEW], onOpenChangeReview: () => undefined },
};

export const AllControlled: Story<HoldBannerProps> = {
  name: 'Hold on all controlled actions, no origin link',
  args: {
    holds: [
      {
        ...HOLD_CHANGE_REVIEW,
        holdId: 'hld_all',
        actionKinds: ['ALL_CONTROLLED'],
        origin: {},
        releaseConditions: [],
      },
    ],
  },
};

export const NoHolds: Story<HoldBannerProps> = {
  name: 'No holds (renders nothing)',
  args: { holds: [] },
};
