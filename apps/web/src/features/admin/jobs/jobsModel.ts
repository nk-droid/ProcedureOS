import type {
  DeadLetterErrorClass,
  DeadLetterSourceKind,
  DeadLetterStatus,
  ListDeadLetterItemsParams,
} from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';

/*
 * What the Jobs section shows and checks before it sends (T17-032, S02 design §4.4, §5.10): labels
 * for the dead-letter enums, the task filter and discard reason rules the server applies again,
 * and waits as text. Nothing here reads the payload an item would replay: the view has none.
 */

export const STATUS_LABELS: Readonly<Record<DeadLetterStatus, MessageId>> = {
  OPEN: 'pos.admin.jobs.status.open',
  REPLAYING: 'pos.admin.jobs.status.replaying',
  RESOLVED: 'pos.admin.jobs.status.resolved',
  DISCARDED: 'pos.admin.jobs.status.discarded',
};

export const SOURCE_LABELS: Readonly<Record<DeadLetterSourceKind, MessageId>> = {
  JOB: 'pos.admin.jobs.source.job',
  EVENT_DELIVERY: 'pos.admin.jobs.source.eventDelivery',
  OUTBOX_FANOUT: 'pos.admin.jobs.source.outboxFanout',
  INBOUND_EVENT: 'pos.admin.jobs.source.inboundEvent',
};

export const ERROR_CLASS_LABELS: Readonly<Record<DeadLetterErrorClass, MessageId>> = {
  TRANSIENT: 'pos.admin.jobs.errorClass.transient',
  PERMANENT: 'pos.admin.jobs.errorClass.permanent',
  TIMEOUT: 'pos.admin.jobs.errorClass.timeout',
  CRASH: 'pos.admin.jobs.errorClass.crash',
};

/** Items waiting for a decision come first: the list opens on them. */
export const DEFAULT_FILTERS: ListDeadLetterItemsParams = { status: 'OPEN' };

/** The contracts' task key rule (`integration.dispatch`). */
const TASK_KEY = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/;
export const TASK_KEY_MAX_LENGTH = 128;

export type FilterChange = {
  readonly [K in keyof ListDeadLetterItemsParams]?: ListDeadLetterItemsParams[K] | undefined;
};

/** The filters with `change` applied: `undefined` or an empty task clears that filter. */
export function withFilters(
  filters: ListDeadLetterItemsParams,
  change: FilterChange,
): ListDeadLetterItemsParams {
  const next = { ...filters, ...change };
  const task = next.task?.trim() ?? '';
  return {
    ...(next.status === undefined ? {} : { status: next.status }),
    ...(next.sourceKind === undefined ? {} : { sourceKind: next.sourceKind }),
    ...(task === '' ? {} : { task }),
  };
}

/** Why a typed task filter cannot be sent; `undefined` when it can (empty means every task). */
export function taskFilterError(taskText: string): MessageId | undefined {
  const task = taskText.trim();
  if (task === '') return undefined;
  return task.length <= TASK_KEY_MAX_LENGTH && TASK_KEY.test(task)
    ? undefined
    : 'pos.admin.jobs.filter.task.invalid';
}

/** S02-DR-094: a discard reason has 10 to 500 characters. */
export const DISCARD_REASON_MIN_LENGTH = 10;
export const DISCARD_REASON_MAX_LENGTH = 500;

export function discardReasonError(reason: string): MessageId | undefined {
  return reason.trim().length < DISCARD_REASON_MIN_LENGTH
    ? 'pos.admin.jobs.discard.tooShort'
    : undefined;
}

const AGE_UNITS: readonly (readonly [MessageId, number])[] = [
  ['pos.time.duration.days', 86_400],
  ['pos.time.duration.hours', 3_600],
  ['pos.time.duration.minutes', 60],
];

/** A wait in its largest whole unit ("2 hours" for 2 h 40 min); seconds below a minute. */
export function ageText(seconds: number): { readonly id: MessageId; readonly count: number } {
  for (const [id, size] of AGE_UNITS) {
    if (seconds >= size) return { id, count: Math.floor(seconds / size) };
  }
  return { id: 'pos.time.duration.seconds', count: Math.max(0, Math.floor(seconds)) };
}
