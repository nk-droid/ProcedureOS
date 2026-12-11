import { isAuthenticatedOnly } from '@procedureos/kernel';
import type { CommandPermission, CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import { registrationViolations } from '../domain/registration-conformance.js';
import type { Registration, RegistrationViolation } from '../domain/registration-conformance.js';

/** The registries a process serves, read once they are sealed. */
export type OperationRegistries = {
  readonly commands: Pick<CommandRegistry, 'names' | 'get'>;
  readonly queries: Pick<QueryRegistry, 'names' | 'get'>;
};

const permissionOf = (permission: CommandPermission) =>
  isAuthenticatedOnly(permission) ? null : permission;

/** Every registered command, then every query, in name order. */
export function registrationsOf(registries: OperationRegistries): Registration[] {
  const registrations: Registration[] = [];
  for (const name of registries.commands.names()) {
    const definition = registries.commands.get(name);
    if (definition === undefined) continue;
    registrations.push({
      kind: 'COMMAND',
      name,
      permission: permissionOf(definition.permission),
      controlled: definition.controlled,
      allowedPrincipals: definition.allowedPrincipals,
      resolvesResource: definition.resource !== undefined,
    });
  }
  for (const name of registries.queries.names()) {
    const definition = registries.queries.get(name);
    if (definition === undefined) continue;
    registrations.push({
      kind: 'QUERY',
      name,
      permission: permissionOf(definition.permission),
      controlled: definition.controlled,
      allowedPrincipals: definition.allowedPrincipals,
      resolvesResource: definition.resource !== undefined,
    });
  }
  return registrations;
}

/** The startup conformance check over the sealed registries (S03-DR-051): every violation. */
export function conformanceViolations(registries: OperationRegistries): RegistrationViolation[] {
  return registrationViolations(registrationsOf(registries));
}
