import type { Clock } from '@procedureos/contracts';
import type {
  AggregateLockRegistry,
  AuditPayloadRegistry,
  CommandRegistry,
} from '@procedureos/kernel';
import {
  ROLE_MAPPING_LOCK,
  ROLE_MEMBER_LOCK,
  addRoleMappingMemberCommand,
  archiveRoleMappingCommand,
  assignRoleCommand,
  createRoleMappingCommand,
  removeRoleMappingMemberCommand,
  revokeRoleAssignmentCommand,
  updateRoleMappingCommand,
} from '../modules/iam/index.js';
import type { IdentityDirectory } from '../modules/iam/index.js';
import {
  GatewaySiteAdminCheck,
  TENANT_SETTINGS_LOCK,
  claimTenantAdministrationCommand,
  updateTenantSettingsCommand,
} from '../modules/tenancy/index.js';
import type { SiteAdminJiraClients } from '../modules/tenancy/index.js';

export type AdministrationCommandDeps = {
  /** The directory `authorize` reads (`ComposedAuthorization.directory`). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /**
   * The S15 gateway's Jira client, for the bootstrap claim's site-administrator check as the
   * calling user. Without it every claim is `SOURCE_UNAVAILABLE`.
   */
  readonly jira?: SiteAdminJiraClients;
  readonly clock: Clock;
  /** The audit writer's payload registry: the commands' `ADMIN` payloads register here. */
  readonly payloads: AuditPayloadRegistry;
};

/**
 * Registers the role-assignment commands (T03-013), the role-mapping commands (T03-017), the
 * bootstrap administration claim (T03-016) and the tenant settings update (T03-008), with the
 * `role_member`, `role_mapping` and `tenant_settings` locks their commands name in `expected`.
 * The claim's precondition is its authorization, so it is `AUTHENTICATED_ONLY`, which the
 * registry accepts only as a kernel registration; the command still admits `USER` principals
 * alone.
 */
export function registerAdministrationCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: AdministrationCommandDeps,
): CommandRegistry {
  locks.register(ROLE_MEMBER_LOCK);
  locks.register(ROLE_MAPPING_LOCK);
  locks.register(TENANT_SETTINGS_LOCK);
  return registry
    .register(assignRoleCommand({ directory: deps.directory, payloads: deps.payloads }))
    .register(revokeRoleAssignmentCommand({ payloads: deps.payloads }))
    .register(createRoleMappingCommand({ payloads: deps.payloads }))
    .register(updateRoleMappingCommand({ payloads: deps.payloads }))
    .register(archiveRoleMappingCommand({ payloads: deps.payloads }))
    .register(addRoleMappingMemberCommand({ directory: deps.directory, payloads: deps.payloads }))
    .register(removeRoleMappingMemberCommand({ payloads: deps.payloads }))
    .register(updateTenantSettingsCommand({ payloads: deps.payloads }))
    .registerKernel(
      claimTenantAdministrationCommand({
        directory: deps.directory,
        siteAdmins:
          deps.jira === undefined
            ? undefined
            : new GatewaySiteAdminCheck({ jira: deps.jira, clock: deps.clock }),
        payloads: deps.payloads,
      }),
    );
}
