import type { Story, StoryMeta } from '../../stories/csf.js';
import { NOW } from '../../stories/fixtures.js';
import { StaleState } from './StaleState.js';
import type { StaleStateProps } from './StaleState.js';

const meta: StoryMeta<StaleStateProps> = { title: 'State/StaleState', component: StaleState };
export default meta;

const refresh = (): void => undefined;

export const RecordChanged: Story<StaleStateProps> = {
  name: 'Record changed, input kept',
  args: { kind: 'RECORD_CHANGED', onRefresh: refresh, inputKept: true, announce: true },
};

export const ContextStale: Story<StaleStateProps> = {
  name: 'Decision context changed',
  args: { kind: 'CONTEXT_STALE', onRefresh: refresh },
};

export const DataAge: Story<StaleStateProps> = {
  name: 'Data older than its tolerance',
  args: { kind: 'DATA_AGE', onRefresh: refresh, asOf: NOW },
};

export const Refreshing: Story<StaleStateProps> = {
  name: 'Refreshing',
  args: { kind: 'RECORD_CHANGED', onRefresh: refresh, refreshing: true },
};
