/**
 * Module `integration` public service interface (S00 §6). Owner: S15.
 * Other modules may import ONLY this file (R-DEP-01).
 *
 * R1 (PRG-DEC-02) serves the execution to Jira issue links: `linkExecutionToIssue`,
 * `getIssueLinks` and `IssueLinkService.recordIssueLink`, which the runtime's start flow calls in
 * its own transaction when a run is started from an issue.
 */
import type { CommandRegistry, QueryRegistry } from '@procedureos/kernel';
import { getIssueLinksQuery } from './app/get-issue-links.js';
import { linkExecutionToIssueCommand } from './app/link-execution-to-issue.js';
import type { IssueLinkModuleDeps } from './app/ports.js';

export { IssueLinkService, principalRef } from './app/issue-link-service.js';
export type { RecordIssueLinkInput } from './app/issue-link-service.js';
export { gatewayIssueVisibility } from './infra/gateway-issue-visibility.js';
export type { VisibilityJiraClients } from './infra/gateway-issue-visibility.js';
export { ExecutionIssueLinkRepository } from './infra/issue-link-repository.js';
export type {
  ExecutionIssueLink,
  LinkedIssue,
  NewExecutionIssueLink,
} from './infra/issue-link-repository.js';
export type { IssueLinkModuleDeps, IssueLinkRunReader, IssueVisibility } from './app/ports.js';

/** Registers `linkExecutionToIssue`; without the browse proof the command is not served. */
export function registerIntegrationCommands(
  registry: CommandRegistry,
  deps: IssueLinkModuleDeps,
): CommandRegistry {
  const { issues } = deps;
  return issues === undefined
    ? registry
    : registry.register(linkExecutionToIssueCommand({ ...deps, issues }));
}

/** Registers `getIssueLinks`. */
export function registerIntegrationQueries(
  registry: QueryRegistry,
  deps: IssueLinkModuleDeps,
): QueryRegistry {
  return registry.register(getIssueLinksQuery(deps));
}
