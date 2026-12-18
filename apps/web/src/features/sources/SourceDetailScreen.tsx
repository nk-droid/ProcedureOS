import { useId, useLayoutEffect, useRef, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ClauseView, PrefixedId, SourceView } from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import type { PageTitle } from '../../app/routing/routes.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { DraftFromSource } from '../drafting/DraftFromSource.js';
import { elementKey, elementOf, groupByKind } from './provenance.js';
import type { Citation, CitationElement } from './provenance.js';
import { useClauseProvenance } from './useClauseProvenance.js';
import type { ProvenanceState } from './useClauseProvenance.js';
import './sources.css';

/*
 * One imported source (T08-030 thin): the page version the snapshot was taken from, then the
 * clauses, one row each: the clause heading, its verbatim text on one line (always rendered as
 * text, never markup; the reader can open it in full), and the rules, obligations, evidence
 * requirements and roles of the compiled procedure that cite it (CMP-012).
 */

const KIND_LABELS: Readonly<Record<CitationElement, MessageId>> = {
  rule: 'pos.sources.cite.rule',
  obligation: 'pos.sources.cite.obligation',
  evidence: 'pos.sources.cite.evidence',
  role: 'pos.sources.cite.role',
  policy: 'pos.sources.cite.policy',
  contextRequirement: 'pos.sources.cite.contextRequirement',
  contextFact: 'pos.sources.cite.contextFact',
  scope: 'pos.sources.cite.scope',
  decisionRules: 'pos.sources.cite.decisionRules',
  step: 'pos.sources.cite.step',
};

/** The number in an unnumbered paragraph's id: `h:_/p2~388badbf` is paragraph 2. */
export function paragraphNumber(id: string): number | undefined {
  const match = /\/p(\d+)(?:~|$)/.exec(id);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * The clause's heading line (it starts with its ID) and the text under it. A clause without an
 * explicit id is named in words, never by its raw anchor.
 */
function clauseParts(clause: ClauseView): {
  title: string | null;
  number: number | undefined;
  raw: string;
  body: string;
} {
  const id = clause.explicitClauseId ?? clause.anchor;
  const newline = clause.text.indexOf('\n');
  const first = newline < 0 ? '' : clause.text.slice(0, newline).trim();
  if (first !== '' && first.startsWith(id)) {
    return {
      title: first,
      number: undefined,
      raw: id,
      body: clause.text.slice(newline + 1).trim(),
    };
  }
  if (clause.explicitClauseId === null) {
    const number = paragraphNumber(id);
    const path = number === undefined ? clause.headingPath.at(-1) : undefined;
    return { title: path ?? null, number, raw: id, body: clause.text };
  }
  return { title: id, number: undefined, raw: id, body: clause.text };
}

function Citations({ citations }: { citations: readonly Citation[] }): React.JSX.Element {
  const t = useT();
  const humanize = useHumanize();
  return (
    <ul className="pos-cites pos-clause__cites">
      {groupByKind(citations).flatMap(([kind, list]) =>
        list.map((citation) => (
          <li
            key={`${kind}:${citation.pointer}:${citation.id}`}
            className="pos-cite"
            data-kind={kind}
          >
            <span className="pos-cite__kind">{t(KIND_LABELS[elementOf(citation)])}</span>{' '}
            <span
              className="pos-cite__id"
              title={citation.pointer === '' ? citation.id : citation.pointer}
            >
              {citation.label ?? humanize(elementKey(citation))}
            </span>
          </li>
        )),
      )}
    </ul>
  );
}

function ClauseRow({
  clause,
  provenance,
}: {
  clause: ClauseView;
  provenance: ProvenanceState;
}): React.JSX.Element {
  const t = useT();
  const headingId = useId();
  const textId = useId();
  const textRef = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const citations =
    provenance.status === 'READY' ? (provenance.citations.get(clause.anchor) ?? []) : [];
  const { title: rawTitle, number, raw, body } = clauseParts(clause);
  const title =
    rawTitle ??
    (number === undefined
      ? t('pos.sources.clause.unnamed')
      : t('pos.sources.clause.paragraph', { number }));
  // The text is held to one line; the toggle appears only when that line actually cuts it off.
  useLayoutEffect(() => {
    const element = textRef.current;
    if (open || element === null) return undefined;
    const measure = (): void => {
      setOverflows(element.scrollWidth > element.clientWidth + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [open, body]);
  return (
    <li
      className="pos-srcclause"
      aria-labelledby={headingId}
      data-clause={clause.anchor}
      data-cited={citations.length > 0}
    >
      <div className="pos-srcclause__head">
        <h3 id={headingId} className="pos-srcclause__title" title={raw}>
          {title}
        </h3>
        {clause.headingPath.length === 0 ? null : (
          <span className="pos-srcclause__path">{clause.headingPath.join(' › ')}</span>
        )}
      </div>
      <div className="pos-srcclause__body">
        <p
          ref={textRef}
          id={textId}
          className={open ? 'pos-srcclause__text' : 'pos-srcclause__text pos-srcclause__text--line'}
        >
          {body}
        </p>
        {open || overflows ? (
          <button
            type="button"
            className="pos-button pos-button--subtle pos-srcclause__more"
            aria-expanded={open}
            aria-controls={textId}
            onClick={() => {
              setOpen(!open);
            }}
          >
            <Msg id={open ? 'pos.sources.clauses.less' : 'pos.sources.clauses.more'} />
          </button>
        ) : null}
      </div>
      {provenance.status === 'READY' ? (
        citations.length > 0 ? (
          <Citations citations={citations} />
        ) : (
          <p className="pos-srcclause__none">
            <Msg id="pos.sources.cite.none" />
          </p>
        )
      ) : null}
    </li>
  );
}

function ProvenanceStatus({ provenance }: { provenance: ProvenanceState }): React.JSX.Element {
  const t = useT();
  return (
    <p className="pos-clist__status" role="status" aria-label={t('pos.sources.provenance.status')}>
      {provenance.status === 'READY' ? (
        <Msg id="pos.sources.provenance.ready" values={{ version: provenance.version.semver }} />
      ) : provenance.status === 'LOADING' ? (
        <Msg id="pos.sources.provenance.loading" />
      ) : provenance.status === 'ERROR' ? (
        <Msg id="pos.sources.provenance.error" />
      ) : (
        <Msg id="pos.sources.provenance.none" />
      )}
    </p>
  );
}

function Clauses({
  snapshotId,
}: {
  snapshotId: SourceView['snapshots'][number]['snapshotId'];
}): React.JSX.Element {
  const [onlyCited, setOnlyCited] = useState(false);
  const clauses = usePosQuery('getSourceClauses', { snapshotId }, { page: { limit: 200 } });
  const { procedures, procedureId, select, state } = useClauseProvenance();
  const headingId = useId();
  const selectId = useId();
  return (
    <section className="pos-scard pos-clist" aria-labelledby={headingId}>
      <div className="pos-clist__head">
        <h2 id={headingId} className="pos-scard__title">
          <Msg id="pos.sources.clauses.title" />
        </h2>
        <div className="pos-clist__tools">
          {procedures.length > 1 ? (
            <span className="pos-clist__pick">
              <label htmlFor={selectId}>
                <Msg id="pos.sources.provenance.procedure" />
              </label>
              <select
                id={selectId}
                className="pos-input"
                value={procedureId ?? ''}
                onChange={(event) => {
                  select(event.target.value);
                }}
              >
                {procedures.map((procedure) => (
                  <option key={procedure.id} value={procedure.id}>
                    {procedure.name}
                  </option>
                ))}
              </select>
            </span>
          ) : null}
          {state.status === 'READY' ? (
            <label className="pos-clist__only">
              <input
                type="checkbox"
                checked={onlyCited}
                onChange={(event) => {
                  setOnlyCited(event.target.checked);
                }}
              />{' '}
              <Msg id="pos.sources.clauses.onlyCited" />
            </label>
          ) : null}
        </div>
      </div>
      <ProvenanceStatus provenance={state} />
      <DataBoundary
        query={clauses}
        target="resource"
        isEmpty={(ok) => ok.result.items.length === 0}
        headingLevel={3}
        empty={
          <EmptyState
            headingLevel={3}
            title={<Msg id="pos.sources.clauses.empty.title" />}
            description={<Msg id="pos.sources.clauses.empty" />}
          />
        }
      >
        {(ok) => {
          const items = ok.result.items.filter(
            (item): item is ClauseView => !('restricted' in item),
          );
          if (items.length === 0) return <NotAvailableState headingLevel={3} />;
          const shown =
            onlyCited && state.status === 'READY'
              ? items.filter((clause) => state.citations.has(clause.anchor))
              : items;
          return (
            <ol className="pos-clauses pos-clist__rows">
              {shown.map((clause) => (
                <ClauseRow key={clause.clauseId} clause={clause} provenance={state} />
              ))}
            </ol>
          );
        }}
      </DataBoundary>
    </section>
  );
}

function Header({
  title,
  source,
}: {
  title: PageTitle;
  source: SourceView | undefined;
}): React.JSX.Element {
  const t = useT();
  const snapshot =
    source?.snapshots.find((item) => item.snapshotId === source.currentSnapshotId) ??
    source?.snapshots[0];
  return (
    <header className="pos-pagehead" data-testid="source-header">
      <div className="pos-pagehead__main">
        <nav className="pos-crumbs" aria-label={t('pos.sources.crumbs')}>
          <Link to={buildDeepLink('sources', {})}>
            <Msg id="pos.route.sources.title" />
          </Link>
        </nav>
        <div className="pos-pagehead__title">
          <h1 className="pos-page-title" tabIndex={-1}>
            {source === undefined ? (
              <Msg
                id={title.id}
                {...(title.values === undefined ? {} : { values: title.values })}
              />
            ) : (
              (source.title ?? source.externalId)
            )}
          </h1>
        </div>
        {snapshot === undefined ? null : (
          <ul className="pos-srccard__facts">
            <li>
              <span data-testid="source-version">
                <Lozenge tone="neutral">
                  <Msg id="pos.sources.pageVersion" values={{ version: snapshot.sourceVersion }} />
                </Lozenge>
              </span>
            </li>
            <li>
              <Msg id="pos.sources.clauseCount" values={{ count: snapshot.clauseCount }} />
            </li>
            <li>
              <Msg id="pos.sources.retrieved" /> <PosTime instant={snapshot.retrievedAt} />
            </li>
          </ul>
        )}
      </div>
    </header>
  );
}

function SourceBody({ source }: { source: SourceView }): React.JSX.Element {
  const snapshot =
    source.snapshots.find((item) => item.snapshotId === source.currentSnapshotId) ??
    source.snapshots[0];
  return snapshot === undefined ? (
    <EmptyState
      headingLevel={2}
      title={<Msg id="pos.sources.noSnapshot.title" />}
      description={<Msg id="pos.sources.noSnapshot" />}
    />
  ) : (
    <>
      <DraftFromSource source={source} />
      <Clauses snapshotId={snapshot.snapshotId} />
      <TechnicalDetails testId="source-technical">
        <dl className="pos-dl">
          <dt>
            <Msg id="pos.sources.contentHash" />
          </dt>
          <dd>
            <code className="pos-code">{snapshot.contentHash}</code>
          </dd>
        </dl>
      </TechnicalDetails>
    </>
  );
}

function SourceDetail({
  sourceId,
  title,
}: {
  sourceId: PrefixedId<'src'>;
  title: PageTitle;
}): React.JSX.Element {
  const source = usePosQuery('getSource', { sourceId });
  const loaded = source.data?.result;
  return (
    <>
      <Header
        title={title}
        source={loaded === undefined || 'restricted' in loaded ? undefined : loaded}
      />
      <DataBoundary query={source} target="resource" headingLevel={2}>
        {(ok) =>
          'restricted' in ok.result ? (
            <NotAvailableState headingLevel={2} />
          ) : (
            <SourceBody source={ok.result} />
          )
        }
      </DataBoundary>
    </>
  );
}

export function SourceDetailScreen({ link, title }: ScreenProps): React.JSX.Element {
  const sourceId = link.route === 'source' ? link.params.sourceId : undefined;
  return sourceId === undefined ? (
    <>
      <PageHeader title={title} />
      <NotAvailableState headingLevel={2} />
    </>
  ) : (
    <SourceDetail sourceId={sourceId} title={title} />
  );
}
