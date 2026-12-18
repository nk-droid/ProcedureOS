import { useId, useState } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { ProcedureView } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { Link } from '../../app/routing/Router.js';
import { PageHeader } from '../../app/routing/screens.js';
import type { ScreenProps } from '../../app/routing/screens.js';
import { DataBoundary } from '../../app/state/DataBoundary.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { DraftWorkbench } from './DraftWorkbench.js';
import { CriticalityLabel } from './Criticality.js';
import './procedures.css';

/*
 * Procedure Library (T17-017 thin): the procedures of the tenant with their latest published
 * version, as a table card, then the draft workbench that creates one. Search starts at two
 * characters; shorter text sends no filter (spec edge case). No saved views in this cut.
 */

const MIN_SEARCH = 2;

function Row({ procedure }: { procedure: ProcedureView }): React.JSX.Element {
  return (
    <tr>
      <th scope="row">
        <Link to={buildDeepLink('procedure', { procedureId: procedure.id })}>{procedure.name}</Link>
        <code className="pos-library__key">{procedure.key}</code>
      </th>
      <td>
        <CriticalityLabel value={procedure.criticality} />
      </td>
      <td>
        {procedure.latestPublishedSemver === null ? (
          <Lozenge tone="neutral">
            <Msg id="pos.procedures.notPublished" />
          </Lozenge>
        ) : (
          <Lozenge tone="done">
            <Msg
              id="pos.procedures.version"
              values={{ version: procedure.latestPublishedSemver }}
            />
          </Lozenge>
        )}
      </td>
      <td className="pos-library__updated">
        <PosTime instant={procedure.updatedAt} />
      </td>
    </tr>
  );
}

export function ProceduresScreen({ title }: ScreenProps): React.JSX.Element {
  const t = useT();
  const [text, setText] = useState('');
  const headingId = useId();
  const searchId = useId();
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
      <section className="pos-pcard pos-library" aria-labelledby={headingId}>
        <div className="pos-pcard__head">
          <h2 id={headingId} className="pos-pcard__title">
            <Msg id="pos.procedures.list.title" />
          </h2>
          <div className="pos-library__search">
            <label className="pos-visually-hidden" htmlFor={searchId}>
              <Msg id="pos.procedures.search" />
            </label>
            <input
              id={searchId}
              className="pos-input"
              type="search"
              name="search"
              autoComplete="off"
              placeholder={t('pos.procedures.search')}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
        </div>
        <DataBoundary
          query={procedures}
          target="area"
          isEmpty={(ok) => ok.result.items.length === 0}
          headingLevel={3}
          empty={
            <p className="pos-library__empty">
              <strong>
                <Msg id="pos.procedures.empty.title" />
              </strong>{' '}
              <Msg id="pos.procedures.empty" />
            </p>
          }
        >
          {(ok) => (
            <table className="pos-table pos-library__table">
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
      <DraftWorkbench />
    </>
  );
}
