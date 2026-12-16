/**
 * Module `work` public service interface (S00 §6). Owner: S11.
 * Other modules may import ONLY this file (R-DEP-01).
 *
 * R1 demo cut (PRG-DEC-02): the runtime-facing gateway (IF-31) with its ports, and
 * `decideApproval` (T11-013) with SINGLE aggregation (T11-006) and SoD facts for S03 (T11-007),
 * and the adapters composition binds the gateway's ports with (T11-012).
 */
export { procedureIrContextSource, workSystemContexts } from './adapters/ir-context-source.js';
export type { SystemContexts } from './adapters/ir-context-source.js';
export { resolverRoleMappingLookup } from './adapters/role-mapping-lookup.js';
export type { RoleMappingResolverPort } from './adapters/role-mapping-lookup.js';
export { registerWorkQueries } from './app/register-queries.js';
export type { WorkQueryDeps } from './app/register-queries.js';
export { registerWorkCommands } from './app/register.js';
export type { WorkCommandDeps } from './app/register.js';
export { WorkHumanTaskGateway } from './gateway/human-task-gateway.js';
export { createWorkRepos } from './gateway/repos.js';
export type { WorkRepos } from './gateway/repos.js';
export type {
  ApprovalRuntime,
  DecideApprovalDeps,
  RunFactsReader,
  IrContextSource,
  RoleMappingLookup,
  WorkGatewayDeps,
} from './ports/index.js';
export type {
  HumanIrContext,
  IrAssignment,
  IrForm,
  IrHumanNode,
  IrRole,
} from './domain/ir-types.js';
export type { FormExpressionEvaluator } from './domain/form-validate.js';
export { HumanPolicyError } from './domain/policy-error.js';
