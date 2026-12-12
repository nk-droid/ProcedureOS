import { useId, useState } from 'react';
import type { RoleView } from '@procedureos/contracts';
import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';
import { usePosQuery } from '../../../app/query/usePosQuery.js';
import { DataBoundary } from '../../../app/state/DataBoundary.js';
import { useAdminRoleName } from '../AdminLayout.js';
import { AssignRoleForm } from './AssignRoleForm.js';
import { RoleAssignments } from './RoleAssignments.js';
import { RoleMappingsPanel } from './RoleMappingsPanel.js';
import { CONSTRAINT_LABELS, useRoleName } from './roleText.js';

/*
 * Roles (T17-019, design §5.5): the tenant's roles (S03 `listRoles`, `roles.manage`) with who
 * holds each, assignment and revocation. A caller without `roles.manage` gets `FORBIDDEN` from the
 * server, shown as the denied state. Custom roles are R2. Role mappings, which procedures bind
 * approvals and tasks to, follow the roles (`RoleMappingsPanel`).
 */

/** Roles are few (11 templates in R1); one page of the contract maximum holds them all. */
const ROLE_PAGE = { limit: 200 } as const;

export function RolesSection(): React.JSX.Element {
  const roles = usePosQuery('listRoles', {}, { page: ROLE_PAGE });
  const adminRole = useAdminRoleName();
  return (
    <>
      <p className="pos-page-intro">
        <Msg id="pos.admin.roles.intro" />
      </p>
      <DataBoundary
        query={roles}
        target="area"
        requiredRole={adminRole}
        isEmpty={(ok) => ok.result.items.length === 0}
        empty={<EmptyState title={<Msg id="pos.admin.roles.empty" />} />}
      >
        {(ok) => (
          <ul className="pos-roles">
            {ok.result.items.map((role) => (
              <RoleCard key={role.key} role={role} />
            ))}
          </ul>
        )}
      </DataBoundary>
      <RoleMappingsPanel />
    </>
  );
}

function RoleCard({ role }: { role: RoleView }): React.JSX.Element {
  const roleName = useRoleName();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className="pos-role" data-testid="pos-role">
      <h2 className="pos-section__title">{roleName(role)}</h2>
      <p className="pos-role__meta">
        <code className="pos-code">{role.key}</code>{' '}
        {role.controlled ? (
          <span className="pos-role__tag">
            <Msg id="pos.admin.roles.controlled" />
          </span>
        ) : null}{' '}
        <Msg id="pos.admin.roles.count" values={{ count: role.activeAssignmentCount }} />
      </p>
      {role.description === '' ? null : <p className="pos-role__description">{role.description}</p>}
      <details className="pos-role__permissions">
        <summary>
          <Msg id="pos.admin.roles.permissions" values={{ count: role.permissions.length }} />
        </summary>
        <ul>
          {role.permissions.map((grant) => (
            <li key={grant.key}>
              <code className="pos-code">{grant.key}</code>{' '}
              <span className="pos-role__tag">
                <Msg id={CONSTRAINT_LABELS[grant.constraint]} />
              </span>
            </li>
          ))}
        </ul>
      </details>
      <button
        type="button"
        className="pos-button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((current) => !current);
        }}
      >
        <Msg id={open ? 'pos.admin.roles.hideHolders' : 'pos.admin.roles.showHolders'} />
      </button>
      <div id={panelId} hidden={!open}>
        {open ? (
          <>
            <h3 className="pos-section__title">
              <Msg id="pos.admin.roles.holders" />
            </h3>
            <RoleAssignments role={role} />
            <h3 className="pos-section__title">
              <Msg id="pos.admin.roles.assign.title" />
            </h3>
            <AssignRoleForm role={role} />
          </>
        ) : null}
      </div>
    </li>
  );
}
