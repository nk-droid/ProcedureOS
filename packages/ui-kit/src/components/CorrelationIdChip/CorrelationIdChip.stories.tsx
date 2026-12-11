import type { Story, StoryMeta } from '../../stories/csf.js';
import { CorrelationIdChip } from './CorrelationIdChip.js';
import type { CorrelationIdChipProps } from './CorrelationIdChip.js';

const meta: StoryMeta<CorrelationIdChipProps> = {
  title: 'Status/CorrelationIdChip',
  component: CorrelationIdChip,
};
export default meta;

export const Default: Story<CorrelationIdChipProps> = {
  name: 'Correlation ID',
  args: { correlationId: 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M' },
};

export const ClipboardBlocked: Story<CorrelationIdChipProps> = {
  name: 'Clipboard blocked by the iframe',
  args: {
    correlationId: 'cor_01JF3Z8K2Q9W4X7Y6V5T3R1N0M',
    copyText: () => Promise.reject(new Error('Clipboard unavailable')),
  },
};
