import { useId, useRef, useState } from 'react';
import type { PrefixedId, SourceView } from '@procedureos/contracts';
import { mapErrorToUiState } from '../../app/bridge/errors.js';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { STATUS_COPY, DRAFTING_POLL_MS, isActive } from './copy.js';
import { DraftingRunView } from './DraftingRunView.js';
import './drafting.css';

/*
 * On a source (judge path B5): draft a procedure from its latest snapshot, by the AI passes or as
 * a plain skeleton, and, when the source has moved on since a procedure was published, draft the
 * update from what changed. Runs execute in the worker; the list and the run view poll.
 */

const NEW_PROCEDURE = '';

/** A procedure key from the source's title: lowercase segments, unique through a time suffix. */
export function procedureKeyFor(title: string, now: number): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'sop';
  return `drafted.${/^[a-z]/.test(slug) ? slug : `sop-${slug}`}-${now.toString(36)}`;
}

type Pending = { readonly mode: 'AI' | 'SKELETON' };

export function DraftFromSource({ source }: { source: SourceView }): React.JSX.Element {
  const headingId = useId();
  const targetId = useId();
  const procedures = usePosQuery('listProcedures', {}, { page: { limit: 50 } });
  const list = procedures.data?.result.items ?? [];
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const target = chosen ?? list[0]?.id ?? NEW_PROCEDURE;
  const [runId, setRunId] = useState<PrefixedId<'exr'> | undefined>(undefined);
  const pending = useRef<Pending>({ mode: 'AI' });

  const start = useCommand('startProcedureDrafting', {
    onSuccess: (ok) => {
      if (ok !== undefined) setRunId(ok.result.runId);
    },
  });
  const create = useCommand('createProcedure', {
    onSuccess: (ok) => {
      if (ok === undefined) return;
      start.submit({
        payload: {
          sourceId: source.sourceId,
          procedureId: ok.result.procedureId,
          mode: pending.current.mode,
        },
      });
    },
  });

  const targetProcedure = list.find((procedure) => procedure.id === target);
  // The drift case: the source has more than one snapshot and the target already has a published
  // version, so the update can be drafted from the clauses that changed since it.
  const baseVersionId = targetProcedure?.latestPublishedVersionId ?? undefined;
  const drift = source.snapshots.length > 1 && baseVersionId !== undefined;
  // Not before the library is known: the target would wrongly default to a new procedure.
  const busy = start.submitting || create.submitting || procedures.isPending;

  const begin = (mode: 'AI' | 'SKELETON', base?: PrefixedId<'pv'>): void => {
    pending.current = { mode };
    if (target === NEW_PROCEDURE) {
      const name = source.title ?? source.externalId;
      create.submit({
        payload: { key: procedureKeyFor(name, Date.now()), name: name.slice(0, 200) },
      });
      return;
    }
    start.submit({
      payload: {
        sourceId: source.sourceId,
        procedureId: target as PrefixedId<'prc'>,
        mode,
        ...(base === undefined ? {} : { baseVersionId: base }),
      },
    });
  };
  const failed = [create, start].find(
    (command) => command.phase === 'REJECTED' || command.phase === 'OUTCOME_UNKNOWN',
  );
  const refusal =
    failed?.error === undefined
      ? undefined
      : mapErrorToUiState(failed.error, { operation: 'command' });

  return (
    <>
      <section
        className="pos-scard pos-draft"
        aria-labelledby={headingId}
        data-testid="draft-panel"
      >
        <h2 id={headingId} className="pos-scard__title">
          <Msg id="pos.drafting.panel.title" />
        </h2>
        <p className="pos-draft__line">
          <Msg id="pos.drafting.panel.intro" />
        </p>
        {list.length === 0 ? null : (
          <div className="pos-field">
            <label className="pos-field__label" htmlFor={targetId}>
              <Msg id="pos.drafting.panel.target" />
            </label>
            <select
              id={targetId}
              className="pos-input"
              value={target}
              onChange={(event) => {
                setChosen(event.target.value);
              }}
            >
              {list.map((procedure) => (
                <option key={procedure.id} value={procedure.id}>
                  {procedure.name}
                </option>
              ))}
              <option value={NEW_PROCEDURE}>
                {/* Rendered through Msg so the option text stays in the catalog. */}
                <Msg id="pos.drafting.panel.target.new" />
              </option>
            </select>
          </div>
        )}
        <div className="pos-draft__actions">
          <button
            type="button"
            className="pos-button pos-button--primary"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) begin('AI');
            }}
          >
            <Msg id={busy ? 'pos.drafting.panel.starting' : 'pos.drafting.panel.ai'} />
          </button>
          {drift ? (
            <button
              type="button"
              className="pos-button"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) begin('AI', baseVersionId);
              }}
            >
              <Msg id="pos.drafting.panel.update" />
            </button>
          ) : null}
          <button
            type="button"
            className="pos-button pos-button--subtle"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) begin('SKELETON');
            }}
          >
            <Msg id="pos.drafting.panel.skeleton" />
          </button>
        </div>
        {drift ? (
          <p className="pos-draft__sub">
            <Msg id="pos.drafting.panel.update.hint" />
          </p>
        ) : null}
        {failed === undefined ? null : (
          <div role="alert" data-testid="draft-refused">
            {refusal === undefined ? null : (
              <p className="pos-draft__note">
                <Msg id={refusal.messageId} />
              </p>
            )}
            <CommandFeedback command={failed as typeof start} />
          </div>
        )}
      </section>
      <RecentRuns sourceId={source.sourceId} selected={runId} onSelect={setRunId} />
      {runId === undefined ? null : <DraftingRunView runId={runId} />}
    </>
  );
}

function RecentRuns({
  sourceId,
  selected,
  onSelect,
}: {
  sourceId: PrefixedId<'src'>;
  selected: PrefixedId<'exr'> | undefined;
  onSelect: (runId: PrefixedId<'exr'>) => void;
}): React.JSX.Element | null {
  const headingId = useId();
  const runs = usePosQuery(
    'listDraftingRuns',
    { sourceId },
    {
      page: { limit: 10 },
      refetchInterval: (query) =>
        query.state.data?.result.items.some((run) => isActive(run.status))
          ? DRAFTING_POLL_MS
          : false,
    },
  );
  const items = runs.data?.result.items ?? [];
  if (items.length === 0) return null;
  const kindOf = (run: (typeof items)[number]): MessageId =>
    run.kind === 'PATCH'
      ? 'pos.drafting.runs.kind.update'
      : run.mode === 'AI'
        ? 'pos.drafting.runs.kind.ai'
        : 'pos.drafting.runs.kind.skeleton';
  return (
    <section className="pos-scard pos-draft" aria-labelledby={headingId} data-testid="draft-runs">
      <h2 id={headingId} className="pos-scard__title">
        <Msg id="pos.drafting.runs.title" />
      </h2>
      <ul className="pos-draft__runs">
        {items.map((run) => (
          <li key={run.runId} className="pos-draft__run" data-selected={run.runId === selected}>
            <span className="pos-draft__run-main">
              <Msg id={kindOf(run)} />
              {run.status === 'SUCCEEDED' && run.reviewItemCount > 0 ? (
                <span className="pos-draft__sub">
                  <Msg id="pos.drafting.runs.review" values={{ count: run.reviewItemCount }} />
                </span>
              ) : null}
            </span>
            <Lozenge
              tone={
                run.status === 'SUCCEEDED' ? 'done' : run.status === 'FAILED' ? 'refused' : 'turn'
              }
            >
              <Msg id={STATUS_COPY[run.status]} />
            </Lozenge>
            <span className="pos-draft__sub">
              <PosTime instant={run.createdAt} variant="relative" />
            </span>
            <button
              type="button"
              className="pos-button pos-button--subtle"
              onClick={() => {
                onSelect(run.runId);
              }}
            >
              <Msg id="pos.drafting.runs.view" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
