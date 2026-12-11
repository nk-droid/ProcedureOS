import type { Instant } from '@procedureos/contracts';
import type { Story, StoryMeta } from '../../stories/csf.js';
import { NOW } from '../../stories/fixtures.js';
import { FreshnessIndicator } from './FreshnessIndicator.js';
import type { FreshnessIndicatorProps } from './FreshnessIndicator.js';

const meta: StoryMeta<FreshnessIndicatorProps> = {
  title: 'Trace/FreshnessIndicator',
  component: FreshnessIndicator,
};
export default meta;

export const Fresh: Story<FreshnessIndicatorProps> = {
  name: 'Fresh',
  args: {
    checkedAt: '2026-12-16T09:25:00.000Z' as Instant,
    state: 'FRESH',
    toleranceSeconds: 900,
    now: NOW,
  },
};

export const Stale: Story<FreshnessIndicatorProps> = {
  name: 'Stale',
  args: {
    checkedAt: '2026-12-16T07:05:00.000Z' as Instant,
    state: 'STALE',
    toleranceSeconds: 900,
    now: NOW,
  },
};

export const Unknown: Story<FreshnessIndicatorProps> = {
  name: 'Unknown, no tolerance',
  args: { checkedAt: '2026-12-15T09:30:00.000Z' as Instant, state: 'UNKNOWN', now: NOW },
};
