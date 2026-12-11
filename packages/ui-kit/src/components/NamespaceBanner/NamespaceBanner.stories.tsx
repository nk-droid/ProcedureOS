import type { Story, StoryMeta } from '../../stories/csf.js';
import { NamespaceBanner } from './NamespaceBanner.js';
import type { NamespaceBannerProps } from './NamespaceBanner.js';

const meta: StoryMeta<NamespaceBannerProps> = {
  title: 'Status/NamespaceBanner',
  component: NamespaceBanner,
};
export default meta;

export const SingleNamespace: Story<NamespaceBannerProps> = {
  name: 'One demo namespace',
  args: { namespaces: [{ namespace: 'demo-acme', label: 'Acme supplier demo' }] },
};

export const SeveralNamespaces: Story<NamespaceBannerProps> = {
  name: 'Several demo namespaces',
  args: {
    namespaces: [
      { namespace: 'demo-acme', label: 'Acme supplier demo' },
      { namespace: 'demo-retro', label: 'Retrospective replay' },
    ],
    headingLevel: 3,
  },
};

export const NoNamespaces: Story<NamespaceBannerProps> = {
  name: 'No demo namespaces (renders nothing)',
  args: { namespaces: [] },
};
