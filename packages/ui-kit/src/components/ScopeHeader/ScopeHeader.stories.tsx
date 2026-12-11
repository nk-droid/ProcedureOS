import type { Story, StoryMeta } from '../../stories/csf.js';
import { SCOPE_RESOLVED, SCOPE_UNRESOLVED } from '../../stories/fixtures.js';
import { ScopeHeader } from './ScopeHeader.js';
import type { ScopeHeaderProps } from './ScopeHeader.js';

const meta: StoryMeta<ScopeHeaderProps> = {
  title: 'Qualification/ScopeHeader',
  component: ScopeHeader,
};
export default meta;

export const Resolved: Story<ScopeHeaderProps> = {
  name: 'Resolved scope (F-NORMAL)',
  args: { scope: SCOPE_RESOLVED, state: 'READY', onCopyId: () => undefined },
};

export const Unresolved: Story<ScopeHeaderProps> = {
  name: 'Unresolved dimensions (F-UNKNOWN)',
  args: { scope: SCOPE_UNRESOLVED, state: 'READY' },
};

export const Loading: Story<ScopeHeaderProps> = {
  name: 'Loading',
  args: { scope: null, state: 'LOADING' },
};

export const NotAvailable: Story<ScopeHeaderProps> = {
  name: 'Not available',
  args: { scope: null, state: 'NOT_AVAILABLE' },
};
