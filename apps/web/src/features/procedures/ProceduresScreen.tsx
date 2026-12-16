import { useId, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ProcedureView } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { Field } from '../../app/ui/Field.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { DraftWorkbench } from './DraftWorkbench.js';

/*
 * Procedure Library (T17-017 thin): the procedures of the tenant with their latest published
 * version. Search starts at two characters; shorter text sends no filter (spec edge case). No
 * saved views and no designer entry in this cut.
 */

const MIN_SEARCH = 2;

function Row({ procedure }: { procedure: ProcedureView }): React.JSX.Element {
  return (
    <tr>
      <th scope="row">
        <Link to={buildDeepLink('procedure', { procedureId: procedure.id })}>{procedure.name}</Link>
        <br />
        <code className="pos-code">{procedure.key}</code>
      </th>
      <td>{procedure.criticality}</td>
      <td>{procedure.latestPublishedSemver ?? <Msg id="pos.procedures.notPublished" />}</td>
      <td>
        <PosTime instant={procedure.updatedAt} />
      </td>
    </tr>
  );
}

export function ProceduresScreen({ title }: ScreenProps): React.JSX.Element {
  const [text, setText] = useState('');
  const headingId = useId();
  const search = text.trim();
  const procedures = usePosQuery(
    'listProcedures',
    search.length >= MIN_SEARCH ? { text: search } : {},
    { page: { limit: 50 }, placeholderData: (previous) => previous },
  );
  return (
    <>
      <PageHeader title={title} />
      <p className="pos-page-intro">
        <Msg id="pos.procedures.intro" />
      </p>
      <DraftWorkbench />
      <section className="pos-section" aria-labelledby={headingId}>
        <h2 id={headingId} className="pos-section__title">
          <Msg id="pos.procedures.list.title" />
        </h2>
        <div className="pos-form">
          <Field label="pos.procedures.search" hint="pos.procedures.search.hint">
            {(ids) => (
              <input
                {...ids}
                className="pos-input"
                type="search"
                name="search"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <DataBoundary
          query={procedures}
          target="area"
          isEmpty={(ok) => ok.result.items.length === 0}
          headingLevel={3}
          empty={
            <EmptyState
              headingLevel={3}
              title={<Msg id="pos.procedures.empty.title" />}
              description={<Msg id="pos.procedures.empty" />}
            />
          }
        >
          {(ok) => (
            <table className="pos-table">
              <thead>
                <tr>
                  <th scope="col">
                    <Msg id="pos.procedures.col.name" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.procedures.col.criticality" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.procedures.col.published" />
                  </th>
                  <th scope="col">
                    <Msg id="pos.procedures.col.updated" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {ok.result.items.map((procedure) => (
                  <Row key={procedure.id} procedure={procedure} />
                ))}
              </tbody>
            </table>
          )}
        </DataBoundary>
      </section>
    </>
  );
}
