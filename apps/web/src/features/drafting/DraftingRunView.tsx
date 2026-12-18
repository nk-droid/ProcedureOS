import { useEffect, useId } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { buildDeepLink } from '@procedureos/contracts';
import type { DraftingReviewItemKind, DraftingRunView as Run } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { posKeys } from '../../app/query/keys.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { SEP } from '../../app/ui/Sep.js';
import { StepGroup, StepRow } from '../../app/ui/StepRow.js';
import type { StepRowProps } from '../../app/ui/StepRow.js';
import {
  DRAFTING_POLL_MS,
  FALLBACK_COPY,
  REVIEW_KIND_COPY,
  STATUS_COPY,
  isActive,
} from './copy.js';
import './drafting.css';

/*
 * One drafting run (judge path B5): the stages while the worker runs, polled every 2 s, then the
 * result: what was drafted, how much of the SOP it covers, what a person must review, and what
 * the compiler still objects to. A fallback or failure is said plainly.
 */

type StageKey =
  'reading' | 'outline' | 'rules' | 'grounding' | 'assembling' | 'compiling' | 'saving';
const STAGE_COPY: Readonly<Record<StageKey, MessageId>> = {
  reading: 'pos.drafting.run.stage.reading',
  outline: 'pos.drafting.run.stage.outline',
  rules: 'pos.drafting.run.stage.rules',
  grounding: 'pos.drafting.run.stage.grounding',
  assembling: 'pos.drafting.run.stage.assembling',
  compiling: 'pos.drafting.run.stage.compiling',
  saving: 'pos.drafting.run.stage.saving',
};
const AI_STAGES: readonly StageKey[] = [
  'reading',
  'outline',
  'rules',
  'grounding',
  'assembling',
  'compiling',
  'saving',
];
const SKELETON_STAGES: readonly StageKey[] = ['reading', 'assembling', 'compiling', 'saving'];

/** Where each pipeline stage sits in the list; the repair rounds belong to compiling. */
const STAGE_OF: Readonly<Record<Run['stage'], StageKey | 'queued' | 'done'>> = {
  QUEUED: 'queued',
  PREPARING: 'reading',
  PASS_OUTLINE: 'outline',
  PASS_RULES: 'rules',
  GROUNDING: 'grounding',
  ASSEMBLING: 'assembling',
  COMPILING: 'compiling',
  REPAIRING: 'compiling',
  SAVING: 'saving',
  DONE: 'done',
};

function Stages({ run }: { run: Run }): React.JSX.Element {
  const list = run.mode === 'AI' ? AI_STAGES : SKELETON_STAGES;
  const at = STAGE_OF[run.stage];
  const position = at === 'queued' ? -1 : at === 'done' ? list.length : list.indexOf(at);
  const finished = run.status === 'SUCCEEDED';
  return (
    <StepGroup title={<Msg id="pos.drafting.run.progress" />} headingLevel={3}>
      {list.map((key, index) => {
        const tone: StepRowProps['tone'] =
          finished || index < position
            ? 'done'
            : index === position && run.status !== 'FAILED'
              ? 'turn'
              : 'neutral';
        const repairing = key === 'compiling' && run.stage === 'REPAIRING';
        return (
          <StepRow
            key={key}
            tone={tone}
            title={
              repairing ? (
                <Msg
                  id="pos.drafting.run.stage.repairing"
                  values={{ round: Math.max(run.counts.repairRounds, 1) }}
                />
              ) : (
                <Msg id={STAGE_COPY[key]} />
              )
            }
            status={tone === 'turn' ? <Msg id="pos.drafting.run.stage.current" /> : undefined}
            data={{ stage: key }}
          />
        );
      })}
    </StepGroup>
  );
}

/** What a person calls a clause: its number, else its heading, else "a clause". */
function useClauseNames(snapshotId: Run['snapshotId']): (clauseId: string) => string {
  const clauses = usePosQuery('getSourceClauses', { snapshotId }, { page: { limit: 200 } });
  const names = new Map<string, string>();
  for (const item of clauses.data?.result.items ?? []) {
    if ('restricted' in item) continue;
    names.set(item.clauseId, item.explicitClauseId ?? item.headingPath.at(-1) ?? '');
  }
  return (clauseId) => names.get(clauseId) ?? '';
}

function Clause({ name }: { name: string }): React.JSX.Element {
  return name === '' ? <Msg id="pos.drafting.coverage.clause" /> : <>{name}</>;
}

function Coverage({ run }: { run: Run }): React.JSX.Element {
  const headingId = useId();
  const nameOf = useClauseNames(run.snapshotId);
  const { total, covered, uncovered } = run.coverage;
  return (
    <section className="pos-draft__section" aria-labelledby={headingId} data-testid="coverage">
      <h3 id={headingId} className="pos-eyebrow">
        <Msg id="pos.drafting.coverage.title" />
      </h3>
      <p className="pos-draft__line">
        <Msg id="pos.drafting.coverage.summary" values={{ covered: covered.length, total }} />
      </p>
      <progress className="pos-draft__bar" value={covered.length} max={Math.max(total, 1)} />
      {uncovered.length === 0 ? null : (
        <>
          <p className="pos-draft__sub">
            <Msg id="pos.drafting.coverage.uncovered" />
          </p>
          <ul className="pos-draft__chips">
            {uncovered.map((clauseId) => (
              <li key={clauseId}>
                <Clause name={nameOf(clauseId)} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ReviewItems({ run }: { run: Run }): React.JSX.Element {
  const headingId = useId();
  const nameOf = useClauseNames(run.snapshotId);
  const groups = new Map<DraftingReviewItemKind, Run['reviewItems']>();
  for (const item of run.reviewItems) {
    groups.set(item.kind, [...(groups.get(item.kind) ?? []), item]);
  }
  return (
    <section className="pos-draft__section" aria-labelledby={headingId} data-testid="review-items">
      <h3 id={headingId} className="pos-eyebrow">
        <Msg id="pos.drafting.review.title" />
      </h3>
      {groups.size === 0 ? (
        <p className="pos-draft__line">
          <Msg id="pos.drafting.review.none" />
        </p>
      ) : (
        [...groups].map(([kind, items]) => (
          <div key={kind} className="pos-draft__group" data-kind={kind}>
            <h4 className="pos-draft__group-title">
              <Msg id={REVIEW_KIND_COPY[kind]} />
              <span>{SEP + String(items.length)}</span>
            </h4>
            <ul className="pos-draft__items">
              {items.map((item) => (
                <li key={item.id} className="pos-draft__item">
                  <span className="pos-draft__tags">
                    <Lozenge tone={item.severity === 'BLOCKING' ? 'refused' : 'neutral'}>
                      <Msg
                        id={
                          item.severity === 'BLOCKING'
                            ? 'pos.drafting.review.blocking'
                            : 'pos.drafting.review.advisory'
                        }
                      />
                    </Lozenge>
                    {item.pointer === null ? null : (
                      <Lozenge tone="waiting">
                        <Msg id="pos.drafting.review.suggestion" />
                      </Lozenge>
                    )}
                  </span>
                  <span className="pos-draft__detail">{item.detail}</span>
                  {item.clauseIds.length === 0 ? null : (
                    <span className="pos-draft__clauses">
                      {item.clauseIds.map((clauseId, index) => (
                        <span key={clauseId}>
                          {index === 0 ? '' : ', '}
                          <Clause name={nameOf(clauseId)} />
                        </span>
                      ))}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

function Diagnostics({ run }: { run: Run }): React.JSX.Element | null {
  const headingId = useId();
  const { remaining, errors, warnings } = run.diagnostics;
  if (remaining.length === 0) return null;
  return (
    <section className="pos-draft__section" aria-labelledby={headingId} data-testid="diagnostics">
      <h3 id={headingId} className="pos-eyebrow">
        <Msg id="pos.drafting.diagnostics.title" />
      </h3>
      <p className="pos-draft__line">
        <Msg id="pos.drafting.diagnostics.counts" values={{ errors, warnings }} />
      </p>
      <ul className="pos-draft__items">
        {remaining.map((diagnostic, index) => (
          <li
            key={`${diagnostic.code}:${diagnostic.pointer}:${String(index)}`}
            className="pos-draft__item"
          >
            <span className="pos-draft__detail">{diagnostic.message}</span>
            {diagnostic.fixHint === null ? null : (
              <span className="pos-draft__clauses">{diagnostic.fixHint}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Result({ run }: { run: Run }): React.JSX.Element {
  const tokens = [run.tokens.input, run.tokens.output].join(SEP);
  const seconds = run.latencyMs === null ? '' : (run.latencyMs / 1000).toFixed(1) + 's';
  const summary: MessageId =
    run.kind === 'PATCH'
      ? 'pos.drafting.run.summary.patch'
      : run.mode === 'AI'
        ? 'pos.drafting.run.summary.ai'
        : 'pos.drafting.run.summary.skeleton';
  return (
    <>
      {run.fallbackReason === null ? null : (
        <p className="pos-draft__note" role="status" data-testid="fallback">
          <Msg id={FALLBACK_COPY[run.fallbackReason]} />
        </p>
      )}
      <p className="pos-draft__line" data-testid="summary">
        <Msg id={summary} values={{ items: run.counts.items, rounds: run.counts.repairRounds }} />
      </p>
      <Coverage run={run} />
      <ReviewItems run={run} />
      <Diagnostics run={run} />
      <div className="pos-draft__actions">
        {run.draftId === null ? (
          <p className="pos-draft__line">
            <Msg id="pos.drafting.run.noDraft" />
          </p>
        ) : (
          <Link
            className="pos-button pos-button--primary"
            to={buildDeepLink('procedure', { procedureId: run.procedureId })}
          >
            <Msg id="pos.drafting.run.open" />
          </Link>
        )}
      </div>
      <TechnicalDetails>
        <dl className="pos-dl">
          {run.provider === null ? null : (
            <>
              <dt>
                <Msg id="pos.drafting.technical.model" />
              </dt>
              <dd>{run.provider.model}</dd>
            </>
          )}
          <dt>
            <Msg id="pos.drafting.technical.tokens" />
          </dt>
          <dd>{tokens}</dd>
          {run.latencyMs === null ? null : (
            <>
              <dt>
                <Msg id="pos.drafting.technical.latency" />
              </dt>
              <dd>{seconds}</dd>
            </>
          )}
        </dl>
      </TechnicalDetails>
    </>
  );
}

export function DraftingRunView({ runId }: { runId: Run['runId'] }): React.JSX.Element {
  const queryClient = useQueryClient();
  const query = usePosQuery(
    'getDraftingRun',
    { runId },
    {
      refetchInterval: (state) =>
        isActive(state.state.data?.result.status) ? DRAFTING_POLL_MS : false,
    },
  );
  const status = query.data?.result.status;
  // A run that ended changes the run list and the sample checklist; both re-read once.
  useEffect(() => {
    if (status !== 'SUCCEEDED' && status !== 'FAILED') return;
    void queryClient.invalidateQueries({ queryKey: posKeys.all('listDraftingRuns') });
    void queryClient.invalidateQueries({ queryKey: posKeys.all('getSampleTourProgress') });
  }, [status, queryClient]);
  const headingId = useId();
  return (
    <section
      className="pos-scard pos-draft"
      aria-labelledby={headingId}
      aria-busy={isActive(status)}
      data-testid="drafting-run"
    >
      <div className="pos-draft__head">
        <h2 id={headingId} className="pos-scard__title">
          <Msg id="pos.drafting.run.title" />
        </h2>
        {status === undefined ? null : (
          <Lozenge
            tone={status === 'SUCCEEDED' ? 'done' : status === 'FAILED' ? 'refused' : 'turn'}
          >
            <Msg id={STATUS_COPY[status]} />
          </Lozenge>
        )}
      </div>
      <DataBoundary query={query} target="resource" headingLevel={3}>
        {(ok) => {
          const run = ok.result;
          return (
            <>
              {run.status === 'FAILED' ? (
                <div role="alert" data-testid="run-failed">
                  <p className="pos-draft__note">
                    <Msg id="pos.drafting.run.failed.title" />
                  </p>
                  <p className="pos-draft__line">
                    <Msg id="pos.drafting.run.failed.body" />
                  </p>
                  {run.error === null ? null : <p className="pos-draft__sub">{run.error.reason}</p>}
                </div>
              ) : null}
              {run.status === 'SUCCEEDED' ? <Result run={run} /> : <Stages run={run} />}
            </>
          );
        }}
      </DataBoundary>
    </section>
  );
}
