import type { Story, StoryMeta } from '../../stories/csf.js';
import {
  ACTIVE_HOLDS,
  HOLDS_FAILED,
  NOW,
  NO_HOLDS,
  QUALIFICATION_ADVERSE,
  QUALIFICATION_EXPIRING,
  QUALIFICATION_EXTERNAL_PENDING,
  QUALIFICATION_NORMAL,
  QUALIFICATION_REFERENCE_UNKNOWN,
} from '../../stories/fixtures.js';
import { QualificationStatusSummary } from './QualificationStatusSummary.js';
import type { QualificationStatusSummaryProps } from './QualificationStatusSummary.js';

const meta: StoryMeta<QualificationStatusSummaryProps> = {
  title: 'Qualification/QualificationStatusSummary',
  component: QualificationStatusSummary,
};
export default meta;

export const Normal: Story<QualificationStatusSummaryProps> = {
  name: 'Qualified, nothing outstanding (F-NORMAL, success)',
  args: { status: QUALIFICATION_NORMAL, state: 'READY', holds: NO_HOLDS, now: NOW },
};

export const Adverse: Story<QualificationStatusSummaryProps> = {
  name: 'Qualified with restrictions (F-ADVERSE)',
  args: { status: QUALIFICATION_ADVERSE, state: 'READY', holds: ACTIVE_HOLDS, now: NOW },
};

export const ExpiringSoon: Story<QualificationStatusSummaryProps> = {
  name: 'Qualified, expiry inside the warning window',
  args: { status: QUALIFICATION_EXPIRING, state: 'READY', holds: NO_HOLDS, now: NOW },
};

export const ExternalPending: Story<QualificationStatusSummaryProps> = {
  name: 'External system pending, never "confirmed"',
  args: { status: QUALIFICATION_EXTERNAL_PENDING, state: 'READY', holds: NO_HOLDS, now: NOW },
};

export const ReferenceAdapterUnknown: Story<QualificationStatusSummaryProps> = {
  name: 'Reference adapter timeout (S17-AC-020)',
  args: { status: QUALIFICATION_REFERENCE_UNKNOWN, state: 'READY', holds: NO_HOLDS, now: NOW },
};

export const HoldsFailed: Story<QualificationStatusSummaryProps> = {
  name: 'Holds region failed: no verdict color',
  args: { status: QUALIFICATION_NORMAL, state: 'READY', holds: HOLDS_FAILED, now: NOW },
};

export const Unavailable: Story<QualificationStatusSummaryProps> = {
  name: 'Qualification region failed (S17-AC-009)',
  args: { status: null, state: 'ERROR', holds: NO_HOLDS, now: NOW },
};

export const Loading: Story<QualificationStatusSummaryProps> = {
  name: 'Loading',
  args: { status: null, state: 'LOADING', now: NOW },
};
