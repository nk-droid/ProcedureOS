/**
 * Module `qualification` public service interface (S00 §6). Owner: S13.
 * Other modules may import ONLY this file (R-DEP-01). The manufacturing semantics arrive as a
 * `QualificationPolicyEngine` from the composition root (D-24).
 */
export { QualificationGatewayService } from './app/qualification-gateway.js';
export { registerQualificationQueries } from './app/register-queries.js';
export type { QualificationQueryDeps } from './app/register-queries.js';
export { registerQualificationCommands } from './app/register.js';
export {
  QUALIFICATION_DECISION_AUDIT_ACTION,
  deciderIndependence,
  recordQualificationDecisionCommand,
} from './app/record-qualification-decision.js';
export type {
  ExecutionQualificationScope,
  ProcedureIrReader,
  QualificationApprovalSource,
  QualificationDecisionFacts,
  QualificationDecisionSource,
  QualificationEvidenceSource,
  QualificationModuleDeps,
  QualificationPrerequisiteReader,
  QualificationRoleLookup,
  QualificationRunFacts,
  QualificationRuntime,
  QualificationScopeSource,
  RecordedApproval,
} from './ports/index.js';
