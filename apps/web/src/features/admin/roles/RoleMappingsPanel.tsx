import { EmptyState } from '@procedureos/ui-kit';
import { Msg } from '../../../app/i18n/Msg.js';

/**
 * Seam for the role-mapping editor (T17-019 step 2, deferred). Role mappings are the named
 * groups of people procedures bind approvals and tasks to (`role-mapping:<key>`, S03-DR-037).
 * The editor needs S03 operations that have no contract in `@procedureos/contracts` yet:
 * `listRoleMappings` / `getRoleMapping` (queries), `createRoleMapping` / `updateRoleMapping` /
 * `archiveRoleMapping` and `addRoleMappingMember` / `removeRoleMappingMember` (commands, all
 * `roles.manage`), plus the served `previewRoleMapping` for the resolved members. When they exist,
 * add them to `bridge/operations.ts` and `COMMAND_INVALIDATIONS`, then replace this panel with the
 * editor: mapping list → members (user/group picker from `AssignRoleForm`) → preview, with
 * groups S03 flags as missing shown as invalid. Until then the panel says it is not available.
 */
export function RoleMappingsPanel(): React.JSX.Element {
  return (
    <section className="pos-section" aria-labelledby="pos-role-mappings">
      <h2 id="pos-role-mappings" className="pos-section__title">
        <Msg id="pos.admin.roles.mappings.title" />
      </h2>
      <EmptyState
        headingLevel={3}
        title={<Msg id="pos.shell.comingSoon.title" />}
        description={<Msg id="pos.admin.roles.mappings.unavailable" />}
      />
    </section>
  );
}
