import { useId } from 'react';
import type { DraftingReviewItemKind, DraftingRunView as Run } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { SEP } from '../../app/ui/Sep.js';
import { REVIEW_KIND_COPY } from './copy.js';
import './drafting.css';

/** What a person calls a clause: its number, else its heading, else "a clause". */
export function useClauseNames(snapshotId: Run['snapshotId']): (clauseId: string) => string {
  const clauses = usePosQuery('getSourceClauses', { snapshotId }, { page: { limit: 200 } });
  const names = new Map<string, string>();
  for (const item of clauses.data?.result.items ?? []) {
    if ('restricted' in item) continue;
    names.set(item.clauseId, item.explicitClauseId ?? item.headingPath.at(-1) ?? '');
  }
  return (clauseId) => names.get(clauseId) ?? '';
}

export function Clause({ name }: { name: string }): React.JSX.Element {
  return name === '' ? <Msg id="pos.drafting.coverage.clause" /> : <>{name}</>;
}

type Item = Run['reviewItems'][number];
/** Where an item is in the draft being edited, and whether a person settled it. */
export type ItemPlace = { readonly done: boolean; readonly onShow: () => void };

function ItemState({ item, done }: { item: Item; done: boolean }): React.JSX.Element {
  if (done) {
    return (
      <Lozenge tone="done">
        <Msg id="pos.drafting.review.done" />
      </Lozenge>
    );
  }
  return item.severity === 'BLOCKING' ? (
    <Lozenge tone="refused">
      <Msg id="pos.drafting.review.blocking" />
    </Lozenge>
  ) : (
    <Lozenge tone="neutral">
      <Msg id="pos.drafting.review.advisory" />
    </Lozenge>
  );
}

/** What the drafter could not settle, by kind. In the editor each item leads to its place. */
export function ReviewItems({
  run,
  placeOf,
}: {
  run: Run;
  placeOf?: (item: Item) => ItemPlace | undefined;
}): React.JSX.Element {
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
              {items.map((item) => {
                const place = placeOf?.(item);
                return (
                  <li key={item.id} className="pos-draft__item">
                    <span className="pos-draft__tags">
                      <ItemState item={item} done={place?.done === true} />
                      {item.pointer === null || placeOf !== undefined ? null : (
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
                    {place === undefined ? null : (
                      <button
                        type="button"
                        className="pos-button pos-button--subtle pos-diag__show"
                        onClick={place.onShow}
                      >
                        <Msg id="pos.procedures.diagnostics.show" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
