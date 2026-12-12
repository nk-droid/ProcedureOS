import { useId, useState } from 'react';
import { DEAD_LETTER_SOURCE_KINDS, DEAD_LETTER_STATUSES } from '@procedureos/contracts';
import type { ListDeadLetterItemsParams } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { useAdminRoleName } from '../AdminLayout.js';
import type { Notice } from '../roles/RoleAssignments.js';
import { DeadLetterItem } from './DeadLetterItem.js';
import type { DeadLetterRefresh } from './DeadLetterItem.js';
import {
  DEFAULT_FILTERS,
  SOURCE_LABELS,
  STATUS_LABELS,
  TASK_KEY_MAX_LENGTH,
  taskFilterError,
  withFilters,
} from './jobsModel.js';

/*
 * Dead-letter items (S02 `listDeadLetterItems`, `tenant.admin`; S02-DR-094, ADM-007): work the
 * kernel stopped retrying, newest first, filtered by status, kind of work and task. An open item
 * can be replayed or discarded with a reason; both name the item's revision, so a second admin's
 * change in between is refused as stale and shown with a refresh, never sent again on its own.
 * The payload an item would replay is not part of the view and is never shown.
 */

const PAGE_STEP = 50;
/** The page size cap (contracts `MAX_PAGE_LIMIT`). */
const MAX_LIMIT = 200;
/** The select value of "Any": no filter. */
const ANY = '';

export function DeadLetterPanel(): React.JSX.Element {
  const adminRole = useAdminRoleName();
  const headingId = useId();
  const [filters, setFilters] = useState<ListDeadLetterItemsParams>(DEFAULT_FILTERS);
  const [limit, setLimit] = useState(PAGE_STEP);
  const [notice, setNotice] = useState<Notice | null>(null);
  const items = usePosQuery('listDeadLetterItems', filters, {
    page: { limit },
    // A new filter or page keeps the shown list until the next one arrives.
    placeholderData: (previous) => previous,
  });
  const refresh: DeadLetterRefresh = async () => (await items.refetch()).data?.result.items;
  const filter = (next: ListDeadLetterItemsParams): void => {
    setFilters(next);
    setLimit(PAGE_STEP);
  };
  return (
    <section className="pos-section pos-jobs__dead-letters" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.admin.jobs.deadLetters" />
      </h2>
      <p className="pos-page-intro">
        <Msg id="pos.admin.jobs.deadLetters.intro" />
      </p>
      <p role="status" className="pos-form__status">
        {notice === null ? null : (
          <Msg id={notice.id} {...(notice.values === undefined ? {} : { values: notice.values })} />
        )}
      </p>
      <DataBoundary query={items} target="area" requiredRole={adminRole} headingLevel={3}>
        {(ok) => (
          <>
            <DeadLetterFilters filters={filters} onFilter={filter} />
            {ok.result.items.length === 0 ? (
              <EmptyState
                headingLevel={3}
                title={<Msg id="pos.admin.jobs.empty.title" />}
                description={<Msg id="pos.admin.jobs.empty" />}
              />
            ) : (
              <ul className="pos-roles">
                {ok.result.items.map((item) => (
                  <DeadLetterItem
                    key={item.id}
                    item={item}
                    refresh={refresh}
                    refreshing={items.isFetching}
                    onNotice={setNotice}
                  />
                ))}
              </ul>
            )}
            {ok.result.nextCursor === undefined ? null : limit < MAX_LIMIT ? (
              <button
                type="button"
                className="pos-button"
                onClick={() => {
                  setLimit((current) => Math.min(current + PAGE_STEP, MAX_LIMIT));
                }}
              >
                <Msg id="pos.admin.jobs.more" />
              </button>
            ) : (
              <p className="pos-field__hint">
                <Msg id="pos.admin.jobs.truncated" values={{ count: MAX_LIMIT }} />
              </p>
            )}
          </>
        )}
      </DataBoundary>
    </section>
  );
}

/** Status and kind apply when chosen; a typed task applies on Apply, once it is a task key. */
function DeadLetterFilters({
  filters,
  onFilter,
}: {
  filters: ListDeadLetterItemsParams;
  onFilter: (next: ListDeadLetterItemsParams) => void;
}): React.JSX.Element {
  const t = useT();
  const statusId = useId();
  const sourceId = useId();
  const taskId = useId();
  const [taskText, setTaskText] = useState(filters.task ?? '');
  const [taskError, setTaskError] = useState<ReturnType<typeof taskFilterError>>(undefined);
  return (
    <form
      className="pos-jobs__filters"
      aria-label={t('pos.admin.jobs.filters')}
      onSubmit={(event) => {
        event.preventDefault();
        const error = taskFilterError(taskText);
        setTaskError(error);
        if (error === undefined) onFilter(withFilters(filters, { task: taskText }));
      }}
    >
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={statusId}>
          <Msg id="pos.admin.jobs.filter.status" />
        </label>
        <select
          id={statusId}
          name="status"
          className="pos-input"
          value={filters.status ?? ANY}
          onChange={(event) => {
            const value = event.target.value;
            onFilter(
              withFilters(filters, {
                status: DEAD_LETTER_STATUSES.find((status) => status === value),
              }),
            );
          }}
        >
          <option value={ANY}>{t('pos.admin.jobs.filter.any')}</option>
          {DEAD_LETTER_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(STATUS_LABELS[status])}
            </option>
          ))}
        </select>
      </div>
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={sourceId}>
          <Msg id="pos.admin.jobs.filter.sourceKind" />
        </label>
        <select
          id={sourceId}
          name="sourceKind"
          className="pos-input"
          value={filters.sourceKind ?? ANY}
          onChange={(event) => {
            const value = event.target.value;
            onFilter(
              withFilters(filters, {
                sourceKind: DEAD_LETTER_SOURCE_KINDS.find((kind) => kind === value),
              }),
            );
          }}
        >
          <option value={ANY}>{t('pos.admin.jobs.filter.any')}</option>
          {DEAD_LETTER_SOURCE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(SOURCE_LABELS[kind])}
            </option>
          ))}
        </select>
      </div>
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={taskId}>
          <Msg id="pos.admin.jobs.filter.task" />
        </label>
        <input
          id={taskId}
          name="task"
          className="pos-input"
          maxLength={TASK_KEY_MAX_LENGTH}
          value={taskText}
          aria-describedby={`${taskId}-hint${taskError === undefined ? '' : ` ${taskId}-error`}`}
          {...(taskError === undefined ? {} : { 'aria-invalid': true })}
          onChange={(event) => {
            setTaskText(event.target.value);
            setTaskError(undefined);
          }}
        />
        <p id={`${taskId}-hint`} className="pos-field__hint">
          <Msg id="pos.admin.jobs.filter.task.hint" />
        </p>
        {taskError === undefined ? null : (
          <p id={`${taskId}-error`} className="pos-field__error" data-testid="pos-field-error">
            <Msg id={taskError} />
          </p>
        )}
      </div>
      <div className="pos-form__actions">
        <button type="submit" className="pos-button">
          <Msg id="pos.admin.jobs.filter.apply" />
        </button>
      </div>
    </form>
  );
}
