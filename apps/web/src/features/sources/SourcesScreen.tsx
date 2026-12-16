import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { SourceSummary } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { SEP } from '../../app/ui/Sep.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { ImportSourceForm } from './ImportSourceForm.js';
import { SourceChanges } from './SourceChanges.js';

/*
 * Sources (T08-030 thin, S04 queries): import a Confluence SOP page and open an imported source.
 * Titles come only from sources the viewer can read now; the server leaves the others out.
 */

function SourceRow({ source }: { source: SourceSummary }): React.JSX.Element {
  return (
    <li className="pos-source">
      <h3 className="pos-source__title">
        <Link to={buildDeepLink('source', { sourceId: source.sourceId })}>
          {source.title ?? source.externalId}
        </Link>
      </h3>
      <p className="pos-source__meta">
        {source.latestImportedVersion === null ? null : (
          <>
            <Msg id="pos.sources.pageVersion" values={{ version: source.latestImportedVersion }} />
            {SEP}
          </>
        )}
        <Msg id="pos.sources.updated" /> <PosTime instant={source.updatedAt} />
      </p>
      <SourceChanges sourceId={source.sourceId} />
    </li>
  );
}

export function SourcesScreen({ title }: ScreenProps): React.JSX.Element {
  const sources = usePosQuery('listSources', {}, { page: { limit: 50 } });
  const headingId = useId();
  return (
    <>
      <PageHeader title={title} />
      <p className="pos-page-intro">
        <Msg id="pos.sources.intro" />
      </p>
      <ImportSourceForm />
      <section className="pos-section" aria-labelledby={headingId}>
        <h2 id={headingId} className="pos-section__title">
          <Msg id="pos.sources.list.title" />
        </h2>
        <DataBoundary
          query={sources}
          target="area"
          isEmpty={(ok) => ok.result.items.length === 0}
          headingLevel={3}
          empty={
            <EmptyState
              headingLevel={3}
              title={<Msg id="pos.sources.empty.title" />}
              description={<Msg id="pos.sources.empty" />}
            />
          }
        >
          {(ok) => (
            <ul className="pos-list">
              {ok.result.items.map((source) => (
                <SourceRow key={source.sourceId} source={source} />
              ))}
            </ul>
          )}
        </DataBoundary>
      </section>
    </>
  );
}
