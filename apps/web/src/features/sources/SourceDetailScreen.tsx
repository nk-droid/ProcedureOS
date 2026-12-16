import { useId, useState } from 'react';
import type { ClauseView, PrefixedId, SourceView } from '@procedureos/contracts';
import { EmptyState, NotAvailableState } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { SEP } from '../../app/ui/Sep.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { groupByKind } from './provenance.js';
import type { Citation, CitationKind } from './provenance.js';
import { useClauseProvenance } from './useClauseProvenance.js';
import type { ProvenanceState } from './useClauseProvenance.js';

/*
 * One imported source (T08-030 thin): the page version the snapshot was taken from, the clauses
 * with their verbatim text (always rendered as text, never markup), and for each clause the
 * rules, evidence requirements and roles of the compiled procedure that cite it (CMP-012).
 */

const KIND_LABELS: Readonly<Record<CitationKind, MessageId>> = {
  rule: 'pos.sources.cite.rule',
  obligation: 'pos.sources.cite.obligation',
  evidence: 'pos.sources.cite.evidence',
  role: 'pos.sources.cite.role',
  other: 'pos.sources.cite.other',
};

function Citations({ citations }: { citations: readonly Citation[] }): React.JSX.Element {
  return (
    <dl className="pos-dl pos-clause__cites">
      {groupByKind(citations).map(([kind, list]) => (
        <div key={kind} className="pos-clause__cite">
          <dt>
            <Msg id={KIND_LABELS[kind]} />
          </dt>
          <dd>
            {list.map((citation, index) => (
              <span key={`${citation.pointer}:${citation.id}`}>
                {index > 0 ? ', ' : null}
                <code className="pos-code" title={citation.pointer}>
                  {citation.id}
                </code>
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ClauseCard({
  clause,
  provenance,
}: {
  clause: ClauseView;
  provenance: ProvenanceState;
}): React.JSX.Element {
  const headingId = useId();
  const citations =
    provenance.status === 'READY' ? (provenance.citations.get(clause.anchor) ?? []) : [];
  return (
    <li className="pos-clause" aria-labelledby={headingId} data-clause={clause.anchor}>
      <h3 id={headingId} className="pos-clause__title">
        {clause.explicitClauseId ?? clause.anchor}
        {clause.headingPath.length === 0 ? null : (
          <span className="pos-clause__path">
            {SEP}
            {clause.headingPath.join(' › ')}
          </span>
        )}
      </h3>
      <p className="pos-clause__text">{clause.text}</p>
      {provenance.status === 'READY' ? (
        citations.length > 0 ? (
          <Citations citations={citations} />
        ) : (
          <p className="pos-field__hint">
            <Msg id="pos.sources.cite.none" />
          </p>
        )
      ) : null}
    </li>
  );
}

function ProvenanceBar({
  provenance,
  onSelect,
  procedureId,
  procedures,
}: {
  provenance: ProvenanceState;
  onSelect: (id: string) => void;
  procedureId: string | undefined;
  procedures: readonly { id: string; name: string }[];
}): React.JSX.Element {
  const selectId = useId();
  const t = useT();
  return (
    <div className="pos-provenance">
      {procedures.length > 1 ? (
        <div className="pos-field">
          <label className="pos-field__label" htmlFor={selectId}>
            <Msg id="pos.sources.provenance.procedure" />
          </label>
          <select
            id={selectId}
            className="pos-input"
            value={procedureId ?? ''}
            onChange={(event) => {
              onSelect(event.target.value);
            }}
          >
            {procedures.map((procedure) => (
              <option key={procedure.id} value={procedure.id}>
                {procedure.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <p className="pos-field__hint" role="status" aria-label={t('pos.sources.provenance.status')}>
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
    </div>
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
  return (
    <section className="pos-section" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.sources.clauses.title" />
      </h2>
      <ProvenanceBar
        provenance={state}
        onSelect={select}
        procedureId={procedureId}
        procedures={procedures.map((p) => ({ id: p.id, name: p.name }))}
      />
      {state.status === 'READY' ? (
        <label className="pos-candidates__option">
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
            <ol className="pos-clauses">
              {shown.map((clause) => (
                <ClauseCard key={clause.clauseId} clause={clause} provenance={state} />
              ))}
            </ol>
          );
        }}
      </DataBoundary>
    </section>
  );
}

function SourceBody({ source }: { source: SourceView }): React.JSX.Element {
  const snapshot =
    source.snapshots.find((item) => item.snapshotId === source.currentSnapshotId) ??
    source.snapshots[0];
  return (
    <>
      <h2 className="pos-section__title">{source.title ?? source.externalId}</h2>
      {snapshot === undefined ? (
        <EmptyState
          headingLevel={3}
          title={<Msg id="pos.sources.noSnapshot.title" />}
          description={<Msg id="pos.sources.noSnapshot" />}
        />
      ) : (
        <>
          <p className="pos-source__version">
            <strong data-testid="source-version">
              <Msg id="pos.sources.pageVersion" values={{ version: snapshot.sourceVersion }} />
            </strong>{' '}
            <Msg id="pos.sources.retrieved" /> <PosTime instant={snapshot.retrievedAt} />
            {SEP}
            <Msg id="pos.sources.clauseCount" values={{ count: snapshot.clauseCount }} />
          </p>
          <p className="pos-field__hint">
            <Msg id="pos.sources.contentHash" />{' '}
            <code className="pos-code">{snapshot.contentHash}</code>
          </p>
          <Clauses snapshotId={snapshot.snapshotId} />
        </>
      )}
    </>
  );
}

function SourceDetail({ sourceId }: { sourceId: PrefixedId<'src'> }): React.JSX.Element {
  const source = usePosQuery('getSource', { sourceId });
  return (
    <DataBoundary query={source} target="resource" headingLevel={2}>
      {(ok) =>
        'restricted' in ok.result ? (
          <NotAvailableState headingLevel={2} />
        ) : (
          <SourceBody source={ok.result} />
        )
      }
    </DataBoundary>
  );
}

export function SourceDetailScreen({ link, title }: ScreenProps): React.JSX.Element {
  const sourceId = link.route === 'source' ? link.params.sourceId : undefined;
  return (
    <>
      <PageHeader title={title} />
      {sourceId === undefined ? (
        <NotAvailableState headingLevel={2} />
      ) : (
        <SourceDetail sourceId={sourceId} />
      )}
    </>
  );
}
