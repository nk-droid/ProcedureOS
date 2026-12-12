import { useId, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { ROLE_MAPPING_AGGREGATE } from '@procedureos/contracts';
import type { GetRoleMappingResult } from '@procedureos/contracts';
import { Msg, useT } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { CommandFeedback } from '../../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../../app/state/useCommand.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { EditMappingForm } from './EditMappingForm.js';
import type { Notice } from './RoleAssignments.js';
import { PURPOSE_LABELS } from './roleText.js';

/*
 * One role mapping (S03 `getRoleMapping`, `roles.manage`): its details, editing, and archiving
 * (`archiveRoleMapping`, one-way, behind a confirm step). An unknown key, like a refused one, is
 * "not available" (INV-11). An archived mapping is shown as it is and can no longer change.
 */

const CREATED_MESSAGE: MessageId = 'pos.admin.mappings.details.createdBy';

export type MappingRefresh = () => Promise<GetRoleMappingResult | undefined>;

export function RoleMappingDetail({
  mappingKey,
  onNotice,
}: {
  mappingKey: string;
  onNotice: (notice: Notice) => void;
}): React.JSX.Element {
  const detail = usePosQuery('getRoleMapping', { mappingKey });
  const refresh: MappingRefresh = async () => (await detail.refetch()).data?.result;
  return (
    <DataBoundary query={detail} target="resource" headingLevel={4}>
      {(ok) => (
        <MappingDetailBody
          mapping={ok.result}
          refresh={refresh}
          refreshing={detail.isFetching}
          onNotice={onNotice}
        />
      )}
    </DataBoundary>
  );
}

function MappingDetailBody({
  mapping,
  refresh,
  refreshing,
  onNotice,
}: {
  mapping: GetRoleMappingResult;
  refresh: MappingRefresh;
  refreshing: boolean;
  onNotice: (notice: Notice) => void;
}): React.JSX.Element {
  const editId = useId();
  const [editing, setEditing] = useState(false);
  const active = mapping.status === 'ACTIVE';
  return (
    <div className="pos-mapping">
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.admin.mappings.details.purpose" />
        </dt>
        <dd>
          <Msg id={PURPOSE_LABELS[mapping.purpose]} />
        </dd>
        <dt>
          <Msg id="pos.admin.mappings.details.permissions" />
        </dt>
        <dd className="pos-permissions__chosen">
          {mapping.requiredPermissions.length === 0 ? (
            <Msg id="pos.admin.mappings.details.none" />
          ) : (
            mapping.requiredPermissions.map((key) => (
              <code key={key} className="pos-code">
                {key}
              </code>
            ))
          )}
        </dd>
        <dt>
          <Msg id="pos.admin.mappings.details.created" />
        </dt>
        <dd>
          <FormattedMessage
            id={CREATED_MESSAGE}
            values={{
              time: <PosTime instant={mapping.createdAt} />,
              who: <code className="pos-code">{mapping.createdBy}</code>,
            }}
          />
        </dd>
        <dt>
          <Msg id="pos.admin.mappings.details.updated" />
        </dt>
        <dd>
          <PosTime instant={mapping.updatedAt} />
        </dd>
      </dl>
      {active ? (
        <>
          <div className="pos-form__actions">
            <button
              type="button"
              className="pos-button"
              aria-expanded={editing}
              aria-controls={editId}
              onClick={() => {
                setEditing((current) => !current);
              }}
            >
              <Msg id={editing ? 'pos.admin.mappings.edit.close' : 'pos.admin.mappings.edit'} />
            </button>
          </div>
          <div id={editId} hidden={!editing}>
            {editing ? (
              <EditMappingForm mapping={mapping} refresh={refresh} refreshing={refreshing} />
            ) : null}
          </div>
        </>
      ) : (
        <p className="pos-banner" data-testid="pos-mapping-archived-note">
          <Msg id="pos.admin.mappings.archivedNote" />
        </p>
      )}
      {active ? (
        <ArchiveMapping
          mapping={mapping}
          refresh={refresh}
          refreshing={refreshing}
          onArchived={() => {
            onNotice({ id: 'pos.admin.mappings.archivedNotice', values: { name: mapping.name } });
          }}
        />
      ) : null}
    </div>
  );
}

/** Archiving is one-way: the confirm step says what it does before anything is sent. */
function ArchiveMapping({
  mapping,
  refresh,
  refreshing,
  onArchived,
}: {
  mapping: GetRoleMappingResult;
  refresh: MappingRefresh;
  refreshing: boolean;
  onArchived: () => void;
}): React.JSX.Element {
  const t = useT();
  const archive = useCommand('archiveRoleMapping', {
    confirm: true,
    reconcile: async () => (await refresh())?.status === 'ARCHIVED',
    onSuccess: onArchived,
  });
  const pending = archive.confirming || archive.submitting;
  return (
    <div className="pos-mapping__archive">
      {pending ? (
        <div
          className="pos-confirm"
          role="group"
          aria-label={t('pos.admin.mappings.archive.label', { name: mapping.name })}
        >
          <p className="pos-confirm__question">
            <Msg id="pos.admin.mappings.archive.question" values={{ name: mapping.name }} />
          </p>
          <p>
            <Msg id="pos.admin.mappings.archive.consequence" values={{ key: mapping.key }} />
          </p>
          <div className="pos-form__actions">
            <button
              type="button"
              className="pos-button pos-button--primary"
              aria-disabled={archive.submitting || undefined}
              onClick={() => {
                archive.confirm();
              }}
            >
              <Msg
                id={
                  archive.submitting
                    ? 'pos.admin.mappings.archive.archiving'
                    : 'pos.admin.mappings.archive.confirm'
                }
              />
            </button>
            <button
              type="button"
              className="pos-button pos-button--subtle"
              onClick={() => {
                archive.cancel();
              }}
            >
              <Msg id="pos.admin.roles.cancel" />
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="pos-button"
          onClick={() => {
            archive.submit({
              payload: { key: mapping.key },
              expected: [
                { aggregate: ROLE_MAPPING_AGGREGATE, id: mapping.id, revision: mapping.revision },
              ],
            });
          }}
        >
          <Msg id="pos.admin.mappings.archive" />
        </button>
      )}
      <CommandFeedback
        command={archive}
        headingLevel={5}
        onRefresh={() => {
          void refresh().then(() => {
            archive.reset();
          });
        }}
        refreshing={refreshing}
      />
    </div>
  );
}
