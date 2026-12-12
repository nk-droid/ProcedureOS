import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILTERS,
  ageText,
  discardReasonError,
  taskFilterError,
  withFilters,
} from './jobsModel.js';

describe('jobs model (T17-032)', () => {
  it('opens on the items waiting for a decision', () => {
    expect(DEFAULT_FILTERS).toStrictEqual({ status: 'OPEN' });
  });

  it('sets or clears one filter and keeps the others', () => {
    expect(withFilters({ status: 'OPEN' }, { task: ' integration.dispatch ' })).toStrictEqual({
      status: 'OPEN',
      task: 'integration.dispatch',
    });
    expect(
      withFilters({ sourceKind: 'JOB', task: 'integration.dispatch' }, { task: '  ' }),
    ).toStrictEqual({ sourceKind: 'JOB' });
    expect(withFilters({ status: 'OPEN', sourceKind: 'JOB' }, { status: undefined })).toStrictEqual(
      { sourceKind: 'JOB' },
    );
    expect(withFilters({}, { sourceKind: 'INBOUND_EVENT' })).toStrictEqual({
      sourceKind: 'INBOUND_EVENT',
    });
  });

  it('accepts task keys as the contracts define them, and an empty filter', () => {
    expect(taskFilterError('')).toBeUndefined();
    expect(taskFilterError('integration.dispatch')).toBeUndefined();
    expect(taskFilterError('kernel.outbox-fanout.retry')).toBeUndefined();
    expect(taskFilterError('dispatch')).toBe('pos.admin.jobs.filter.task.invalid');
    expect(taskFilterError('Integration.Dispatch')).toBe('pos.admin.jobs.filter.task.invalid');
    expect(taskFilterError(`a.${'b'.repeat(127)}`)).toBe('pos.admin.jobs.filter.task.invalid');
  });

  it('needs a discard reason of at least 10 characters', () => {
    expect(discardReasonError('  disk full! ')).toBeUndefined();
    expect(discardReasonError('  short   ')).toBe('pos.admin.jobs.discard.tooShort');
    expect(discardReasonError('')).toBe('pos.admin.jobs.discard.tooShort');
  });

  it('states a wait in its largest whole unit', () => {
    expect(ageText(0)).toStrictEqual({ id: 'pos.time.duration.seconds', count: 0 });
    expect(ageText(59)).toStrictEqual({ id: 'pos.time.duration.seconds', count: 59 });
    expect(ageText(150)).toStrictEqual({ id: 'pos.time.duration.minutes', count: 2 });
    expect(ageText(9_600)).toStrictEqual({ id: 'pos.time.duration.hours', count: 2 });
    expect(ageText(3 * 86_400 + 5)).toStrictEqual({ id: 'pos.time.duration.days', count: 3 });
  });
});
