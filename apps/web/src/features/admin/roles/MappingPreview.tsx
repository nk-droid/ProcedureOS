import { useId, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import type { PreviewRoleMappingResult } from '@procedureos/contracts';
import { Msg } from '../../../app/i18n/Msg.js';
import type { MessageId } from '../../../app/i18n/messages.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { PosTime } from '../../../app/ui/PosTime.js';
import { RESOLUTION_MESSAGES } from './roleText.js';

/*
 * Who a role mapping resolves to now (S03 `previewRoleMapping`, `roles.manage`, design §5.6),
 * read on request with each group's members as Atlassian lists them for the caller. The status
 * is S03's: `PARTIAL` when a group could not be listed (for example a group deleted in
 * Atlassian), `EMPTY` with no member in effect, `UNMAPPED` once archived. The groups it could not
 * list are marked; the screen adds no verdict of its own (T17-019 edge case).
 */

/** People listed at most; a preview may name thousands. */
const PEOPLE_SHOWN = 200;
const RESOLVED_AT_MESSAGE: MessageId = 'pos.admin.mappings.preview.resolvedAt';

export function MappingPreview({ mappingKey }: { mappingKey: string }): React.JSX.Element {
  const headingId = useId();
  const [requested, setRequested] = useState(false);
  const preview = usePosQuery(
    'previewRoleMapping',
    { mappingKey, expandGroups: true },
    { enabled: requested },
  );
  return (
    <section className="pos-mapping__preview" aria-labelledby={headingId}>
      <h4 id={headingId} className="pos-section__title">
        <Msg id="pos.admin.mappings.preview" />
      </h4>
      <p className="pos-field__hint">
        <Msg id="pos.admin.mappings.preview.intro" />
      </p>
      {requested ? (
        <DataBoundary query={preview} target="area" headingLevel={5}>
          {(ok) => <PreviewResult preview={ok.result} />}
        </DataBoundary>
      ) : null}
      <button
        type="button"
        className="pos-button"
        aria-disabled={preview.isFetching || undefined}
        onClick={() => {
          if (!requested) setRequested(true);
          else if (!preview.isFetching) void preview.refetch();
        }}
      >
        <Msg
          id={requested ? 'pos.admin.mappings.preview.again' : 'pos.admin.mappings.preview.run'}
        />
      </button>
    </section>
  );
}

function PreviewResult({ preview }: { preview: PreviewRoleMappingResult }): React.JSX.Element {
  const groupNames = new Map(
    preview.groups.map((group) => [group.groupId, group.displayName ?? group.groupId]),
  );
  const people = preview.users.slice(0, PEOPLE_SHOWN);
  return (
    <div data-testid="pos-mapping-preview">
      <p
        className={preview.status === 'RESOLVED' ? undefined : 'pos-banner'}
        data-testid="pos-mapping-resolution"
        data-status={preview.status}
      >
        <Msg id={RESOLUTION_MESSAGES[preview.status]} />
      </p>
      <p className="pos-role__holder-meta">
        <FormattedMessage
          id={RESOLVED_AT_MESSAGE}
          values={{ time: <PosTime instant={preview.resolvedAt} /> }}
        />
      </p>
      <h5 className="pos-section__title">
        <Msg id="pos.admin.mappings.preview.groups" />
      </h5>
      {preview.groups.length === 0 ? (
        <p>
          <Msg id="pos.admin.mappings.preview.noGroups" />
        </p>
      ) : (
        <ul className="pos-role__holders">
          {preview.groups.map((group) => (
            <li
              key={group.groupId}
              className="pos-role__holder"
              data-testid="pos-preview-group"
              data-expanded={group.expanded}
            >
              <span className="pos-role__holder-name">
                {group.displayName ?? <code className="pos-code">{group.groupId}</code>}
              </span>
              {group.memberDecisionGrant ? (
                <>
                  {' '}
                  <span className="pos-role__tag">
                    <Msg id="pos.admin.mappings.members.decisionGrant" />
                  </span>
                </>
              ) : null}{' '}
              <span className={group.expanded ? 'pos-role__tag' : 'pos-role__tag pos-tag--warning'}>
                <Msg
                  id={
                    !group.expanded
                      ? 'pos.admin.mappings.preview.notListed'
                      : group.truncated
                        ? 'pos.admin.mappings.preview.truncatedGroup'
                        : 'pos.admin.mappings.preview.listed'
                  }
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      <h5 className="pos-section__title">
        <Msg id="pos.admin.mappings.preview.people" />
      </h5>
      {people.length === 0 ? (
        <p>
          <Msg id="pos.admin.mappings.preview.noPeople" />
        </p>
      ) : (
        <ul className="pos-role__holders">
          {people.map((user) => (
            <li key={user.accountId} className="pos-role__holder" data-testid="pos-preview-user">
              <span className="pos-role__holder-name">
                {user.displayName ?? <code className="pos-code">{user.accountId}</code>}
              </span>{' '}
              <span className="pos-role__tag">
                {user.via === 'DIRECT' || user.groupId === undefined ? (
                  <Msg id="pos.admin.mappings.preview.direct" />
                ) : (
                  <Msg
                    id="pos.admin.mappings.preview.viaGroup"
                    values={{ group: groupNames.get(user.groupId) ?? user.groupId }}
                  />
                )}
              </span>
              {user.active ? null : (
                <>
                  {' '}
                  <span className="pos-role__tag">
                    <Msg id="pos.admin.roles.assign.inactive" />
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {preview.users.length > PEOPLE_SHOWN ? (
        <p className="pos-field__hint">
          <Msg id="pos.admin.mappings.preview.limited" values={{ count: PEOPLE_SHOWN }} />
        </p>
      ) : null}
    </div>
  );
}
