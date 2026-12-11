import type { Story, StoryMeta } from '../../stories/csf.js';
import { DataOriginLabel } from './DataOriginLabel.js';
import type { DataOriginLabelProps } from './DataOriginLabel.js';

const meta: StoryMeta<DataOriginLabelProps> = {
  title: 'Status/DataOriginLabel',
  component: DataOriginLabel,
};
export default meta;

export const Synthetic: Story<DataOriginLabelProps> = {
  name: 'Synthetic sample data with namespace',
  args: { origin: 'SYNTHETIC', namespace: 'demo-acme' },
};

export const Sandbox: Story<DataOriginLabelProps> = {
  name: 'Sandbox',
  args: { origin: 'SANDBOX' },
};

export const Retrospective: Story<DataOriginLabelProps> = {
  name: 'Retrospective (distinct from synthetic)',
  args: { origin: 'RETROSPECTIVE', size: 'medium' },
};

export const LiveAlways: Story<DataOriginLabelProps> = {
  name: 'Live, shown with mode="always"',
  args: { origin: 'LIVE', mode: 'always' },
};

export const LiveHidden: Story<DataOriginLabelProps> = {
  name: 'Live, hidden by default',
  args: { origin: 'LIVE' },
};
