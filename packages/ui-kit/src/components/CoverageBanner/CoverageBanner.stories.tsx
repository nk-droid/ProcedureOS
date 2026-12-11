import type { Story, StoryMeta } from '../../stories/csf.js';
import {
  COVERAGE_CONFLUENCE_COMPLETE,
  COVERAGE_CONFLUENCE_LIMITED,
  COVERAGE_JIRA_COMPLETE,
  COVERAGE_REGISTRY_UNAVAILABLE,
} from '../../stories/traceFixtures.js';
import { CoverageBanner } from './CoverageBanner.js';
import type { CoverageBannerProps } from './CoverageBanner.js';

const meta: StoryMeta<CoverageBannerProps> = {
  title: 'Trace/CoverageBanner',
  component: CoverageBanner,
};
export default meta;

export const CompleteWithinScope: Story<CoverageBannerProps> = {
  name: 'Complete within declared scopes',
  args: { sources: [COVERAGE_JIRA_COMPLETE, COVERAGE_CONFLUENCE_COMPLETE] },
};

export const SourceUnavailable: Story<CoverageBannerProps> = {
  name: 'One source unavailable (F-UNKNOWN)',
  args: { sources: [COVERAGE_JIRA_COMPLETE, COVERAGE_REGISTRY_UNAVAILABLE] },
};

export const AccessLimited: Story<CoverageBannerProps> = {
  name: 'Access limited',
  args: { sources: [COVERAGE_CONFLUENCE_LIMITED] },
};

export const NoSources: Story<CoverageBannerProps> = {
  name: 'No sources checked',
  args: { sources: [] },
};
