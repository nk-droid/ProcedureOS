import { useId } from 'react';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { ImportSourceForm } from './ImportSourceForm.js';
import { SourceCard } from './SourceChanges.js';
import './sources.css';

/*
 * Sources (T08-030 thin, S04 queries): import a Confluence SOP page, then one card per imported
 * source with its page version and what changed on Confluence. Titles come only from sources the
 * viewer can read now; the server leaves the others out.
 */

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
      <section aria-labelledby={headingId}>
        <h2 id={headingId} className="pos-slist__title">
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
                <SourceCard key={source.sourceId} source={source} />
              ))}
            </ul>
          )}
        </DataBoundary>
      </section>
    </>
  );
}
