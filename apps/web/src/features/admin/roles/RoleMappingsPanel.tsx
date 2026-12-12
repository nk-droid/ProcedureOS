import { useId, useState } from 'react';
import type { RoleMappingView } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { useAdminRoleName } from '../AdminLayout.js';
import { CreateMappingForm } from './CreateMappingForm.js';
import { mappingReference } from './mappingModel.js';
import type { Notice } from './RoleAssignments.js';
import { RoleMappingDetail } from './RoleMappingDetail.js';
import { PURPOSE_LABELS } from './roleText.js';

/*
 * Role mappings (T17-019 step 2, S03 design §4.5–4.6): the named groups of people and Atlassian
 * groups procedures bind approvals and tasks to (`role-mapping:<key>`, S03-DR-037). The list is
 * S03 `listRoleMappings` (`roles.manage`, ordered by key); a caller without the permission gets
 * `FORBIDDEN`, shown here as the denied state, and every change is refused the same way at the
 * form that sent it. Nothing here decides access: the server does.
 */

const PAGE_STEP = 50;
/** The page size cap (contracts `MAX_PAGE_LIMIT`). */
const MAX_LIMIT = 200;

export function RoleMappingsPanel(): React.JSX.Element {
  const adminRole = useAdminRoleName();
  const headingId = useId();
  const formId = useId();
  const [includeArchived, setIncludeArchived] = useState(false);
  const [limit, setLimit] = useState(PAGE_STEP);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const mappings = usePosQuery(
    'listRoleMappings',
    includeArchived ? { includeArchived: true } : {},
    // A new filter or page keeps the shown list until the next one arrives.
    { page: { limit }, placeholderData: (previous) => previous },
  );
  return (
    <section className="pos-section pos-mappings" aria-labelledby={headingId}>
      <h2 id={headingId} className="pos-section__title">
        <Msg id="pos.admin.roles.mappings.title" />
      </h2>
      <p className="pos-page-intro">
        <Msg id="pos.admin.mappings.intro" />
      </p>
      <p role="status" className="pos-form__status">
        {notice === null ? null : (
          <Msg id={notice.id} {...(notice.values === undefined ? {} : { values: notice.values })} />
        )}
      </p>
      <DataBoundary query={mappings} target="area" requiredRole={adminRole} headingLevel={3}>
        {(ok) => (
          <>
            <label className="pos-candidates__option">
              <input
                type="checkbox"
                name="includeArchived"
                checked={includeArchived}
                onChange={(event) => {
                  setIncludeArchived(event.target.checked);
                }}
              />{' '}
              <Msg id="pos.admin.mappings.showArchived" />
            </label>
            {ok.result.items.length === 0 ? (
              <EmptyState
                headingLevel={3}
                title={<Msg id="pos.admin.mappings.empty.title" />}
                description={<Msg id="pos.admin.mappings.empty" />}
              />
            ) : (
              <ul className="pos-roles">
                {ok.result.items.map((mapping) => (
                  <MappingCard key={mapping.id} mapping={mapping} onNotice={setNotice} />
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
                <Msg id="pos.admin.mappings.more" />
              </button>
            ) : (
              <p className="pos-field__hint">
                <Msg id="pos.admin.mappings.truncated" values={{ count: MAX_LIMIT }} />
              </p>
            )}
            <div className="pos-mappings__create">
              <button
                type="button"
                className="pos-button"
                aria-expanded={creating}
                aria-controls={formId}
                onClick={() => {
                  setCreating((current) => !current);
                }}
              >
                <Msg id="pos.admin.mappings.new" />
              </button>
              <div id={formId} hidden={!creating}>
                {creating ? (
                  <CreateMappingForm
                    onCreated={(name) => {
                      setNotice({ id: 'pos.admin.mappings.created', values: { name } });
                      setCreating(false);
                    }}
                    onCancel={() => {
                      setCreating(false);
                    }}
                  />
                ) : null}
              </div>
            </div>
          </>
        )}
      </DataBoundary>
    </section>
  );
}

function MappingCard({
  mapping,
  onNotice,
}: {
  mapping: RoleMappingView;
  onNotice: (notice: Notice) => void;
}): React.JSX.Element {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const reference = mappingReference(mapping.key);
  return (
    <li className="pos-role" data-testid="pos-role-mapping">
      <h3 className="pos-section__title">{mapping.name}</h3>
      <p className="pos-role__meta">
        <code className="pos-code">{reference}</code>{' '}
        <span className="pos-role__tag">
          <Msg id={PURPOSE_LABELS[mapping.purpose]} />
        </span>
        {mapping.controlled ? (
          <>
            {' '}
            <span className="pos-role__tag">
              <Msg id="pos.admin.mappings.controlled" />
            </span>
          </>
        ) : null}
        {mapping.status === 'ARCHIVED' ? (
          <>
            {' '}
            <span className="pos-role__tag" data-testid="pos-mapping-archived">
              <Msg id="pos.admin.mappings.archived" />
            </span>
          </>
        ) : null}{' '}
        <Msg id="pos.admin.mappings.count" values={{ count: mapping.activeMemberCount }} />
      </p>
      {mapping.description === '' ? null : (
        <p className="pos-role__description">{mapping.description}</p>
      )}
      <button
        type="button"
        className="pos-button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((current) => !current);
        }}
      >
        <Msg id={open ? 'pos.admin.mappings.hide' : 'pos.admin.mappings.manage'} />
      </button>
      <div id={panelId} hidden={!open}>
        {open ? <RoleMappingDetail mappingKey={mapping.key} onNotice={onNotice} /> : null}
      </div>
    </li>
  );
}
