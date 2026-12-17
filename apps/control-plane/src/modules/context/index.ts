/**
 * Module `context` public service interface (S00 §6). Owner: S05.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export {
  ContextRegistry,
  REGISTRY_ACTOR,
  contextValidationRejection,
} from './app/context-registry.js';
export type {
  ContextRegistryCatalog,
  ContextRegistryOptions,
  ProvidedFactSchema,
  RegisterContractInput,
  RegisterFactSchemaInput,
  RegisteredContract,
  RegisteredFactSchema,
} from './app/context-registry.js';
export type { ContractValidation, RegistryView } from './domain/contract-rules.js';
export type { RegisteredFor } from './infra/registry-repository.js';
export { ContextExtensionCatalog } from './registry/adapter.registry.js';
export { SubjectResolution } from './app/subject-resolution.js';
export type { StableIdOption } from './app/subject-resolution.js';
export { externalValuesOf, resolveRows, validAt } from './domain/resolution.js';
export type { ResolutionRow, ResolveOptions } from './domain/resolution.js';
export { ContextResolver } from './resolver/resolve.service.js';
export type {
  ContextResolverDeps,
  RegisterBindings,
  ResolveRequest,
  ResolverCatalog,
} from './resolver/resolve.service.js';
export { SnapshotWriter } from './resolver/snapshot-writer.js';
export { contextBlockingError } from './domain/blocking.js';
export type { ContextBlockingCode, ContextBlockingError } from './domain/blocking.js';
export { interactivePrincipal } from './domain/principal-policy.js';
export type { EvaluationPrincipal } from './domain/principal-policy.js';
export { displayCoverage } from './domain/coverage.js';
export {
  JIRA_REGISTER_ADAPTER_REF,
  JiraRegisterAdapter,
} from './adapters/jira-register/adapter.js';
export type { JiraRegisterAdapterConfig } from './adapters/jira-register/adapter.js';
export type { JiraRegisterPort } from './ports/jira-register.port.js';
export { ExplanationService } from './explain/explanation.service.js';
export type { ExplanationServiceDeps } from './explain/explanation.service.js';
export type {
  DecisionChainView,
  DecisionId,
  DecisionRecordReader,
  DecisionTraceView,
  RunContextStatus,
  RunId,
} from './ports/decision-record-reader.port.js';
export type { ViewerAccess, ViewerObject, ViewerVisibility } from './ports/viewer-access.port.js';
export { JiraViewerAccess } from './adapters/jira-register/viewer-access.js';
export { proposeSubjectMappingCommand } from './app/commands/propose-subject-mapping.js';
export { reviewSubjectMappingCommand } from './app/commands/review-subject-mapping.js';
export { conflictingRows, duplicateRow, intervalsOverlap } from './domain/mapping-conflicts.js';
export { registerContextCommands } from './app/register.js';
export type { ContextCommandDeps } from './app/register.js';
export { recordIssueSecurityAttestationCommand } from './app/commands/record-issue-security-attestation.js';
export type { IssueSecurityAttestationDeps } from './app/commands/record-issue-security-attestation.js';
export { listIssueSecurityAttestationsQuery } from './app/queries/list-issue-security-attestations.js';
export {
  findRegisterAttestation,
  listRegisterAttestations,
  upsertRegisterAttestation,
} from './infra/attestation-repository.js';
export { IssueSecurityCheckError } from './ports/issue-security.port.js';
export type {
  AttestedRegister,
  IssueSecurityCheck,
  ProjectIssueSecurity,
} from './ports/issue-security.port.js';
export {
  gatewayIssueSecurityCheck,
  ISSUE_SECURITY_CHECK_BUDGET_MS,
} from './adapters/jira-register/gateway-issue-security.js';
export type { IssueSecurityJiraClients } from './adapters/jira-register/gateway-issue-security.js';
export { registerContextQueries } from './app/register-queries.js';
export type { ContextQueryDeps } from './app/register-queries.js';
export { readSnapshot as readContextSnapshot } from './infra/snapshot-repository.js';
