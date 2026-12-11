import type { Story, StoryMeta } from '../../stories/csf.js';
import { PartialDataBanner } from './PartialDataBanner.js';
import type { PartialDataBannerProps } from './PartialDataBanner.js';

const meta: StoryMeta<PartialDataBannerProps> = {
  title: 'State/PartialDataBanner',
  component: PartialDataBanner,
};
export default meta;

export const OneSection: Story<PartialDataBannerProps> = {
  name: 'One section missing',
  args: { missing: ['Control plane status'] },
};

export const SeveralSections: Story<PartialDataBannerProps> = {
  name: 'Several sections missing, with the correlation ID',
  args: {
    missing: ['Active holds', 'External confirmation'],
    correlationId: 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M',
  },
};
