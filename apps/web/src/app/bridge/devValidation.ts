import {
  AdminHealthOverview,
  CompilationResultView,
  DiffSourceSnapshotsResult,
  ExecutionSummary,
  ExecutionView,
  DraftingRunSummary,
  DraftingRunView,
  GetExecutionObligationsResult,
  GetExecutionTimelineResult,
  GetIssueLinksResult,
  GetRejectedAttemptsResult,
  EvidenceVersionView,
  GetEvidenceResult,
  GetRequiredEvidenceResult,
  GetSourceResult,
  GetSourceSnapshotResult,
  PermissionFilteredExplanation,
  ProcedureView,
  SourceClauseItem,
  SourceSummary,
  BackgroundJobHealth,
  DeadLetterItemView,
  GetMyCapabilitiesResult,
  GetRoleMappingResult,
  InstallationDetails,
  IssueSecurityAttestations,
  PreviewRoleMappingResult,
  RoleAssignmentView,
  RoleMappingView,
  RoleView,
  SearchPrincipalsResult,
  SystemStatus,
  SampleTourProgress,
  SampleWorkspaceView,
  TenantSettingsView,
  ListProcedureDraftsResult,
  ListProcedureVersionsResult,
  ProcedureDraftView,
  ProcedureVersionDiffView,
  QualificationStatusView,
} from '@procedureos/contracts';
import { GetApprovalHistoryResult, TaskDetailView } from '@procedureos/contracts/work';
import type { QueryName } from './operations.js';

type Schema = { parse(value: unknown): unknown };

/** A LIST query's page (S00 §8.6): every item must match the owner's item schema. */
function pageOf(item: Schema): Schema {
  return {
    parse(value) {
      const items: unknown =
        typeof value === 'object' && value !== null ? Reflect.get(value, 'items') : undefined;
      if (!Array.isArray(items)) throw new TypeError('Expected a page of items');
      for (const entry of items) item.parse(entry);
      return value;
    },
  };
}

/**
 * Owner result schemas, checked in development and test builds only (design §4.2): a contract
 * drift fails loudly while developing instead of rendering wrong data. Loaded lazily, so Zod and
 * the schemas stay out of production bundles.
 */
const RESULT_SCHEMAS: Readonly<Record<QueryName, Schema>> = {
  getSystemStatus: SystemStatus,
  getMyCapabilities: GetMyCapabilitiesResult,
  previewRoleMapping: PreviewRoleMappingResult,
  getTenantSettings: TenantSettingsView,
  listRoles: pageOf(RoleView),
  listRoleAssignments: pageOf(RoleAssignmentView),
  searchPrincipals: SearchPrincipalsResult,
  listRoleMappings: pageOf(RoleMappingView),
  getRoleMapping: GetRoleMappingResult,
  getBackgroundJobHealth: BackgroundJobHealth,
  listDeadLetterItems: pageOf(DeadLetterItemView),
  getInstallationDetails: InstallationDetails,
  listIssueSecurityAttestations: IssueSecurityAttestations,
  getAdminHealthOverview: AdminHealthOverview,
  listSources: pageOf(SourceSummary),
  getSource: GetSourceResult,
  getSourceSnapshot: GetSourceSnapshotResult,
  getSourceClauses: pageOf(SourceClauseItem),
  diffSourceSnapshots: DiffSourceSnapshotsResult,
  listProcedures: pageOf(ProcedureView),
  getProcedure: ProcedureView,
  getCompilationResult: CompilationResultView,
  listExecutions: pageOf(ExecutionSummary),
  getExecution: ExecutionView,
  getExecutionObligations: GetExecutionObligationsResult,
  getRequiredEvidence: GetRequiredEvidenceResult,
  getEvidence: GetEvidenceResult,
  listEvidence: pageOf(EvidenceVersionView),
  getExecutionTimeline: GetExecutionTimelineResult,
  getRejectedAttempts: GetRejectedAttemptsResult,
  listProcedureVersions: ListProcedureVersionsResult,
  getProcedureDraft: ProcedureDraftView,
  listProcedureDrafts: ListProcedureDraftsResult,
  getProcedureVersionDiff: ProcedureVersionDiffView,
  getIssueLinks: GetIssueLinksResult,
  getDecisionExplanation: PermissionFilteredExplanation,
  getTaskDetail: TaskDetailView,
  getApprovalHistory: GetApprovalHistoryResult,
  getDraftingRun: DraftingRunView,
  listDraftingRuns: pageOf(DraftingRunSummary),
  getSampleWorkspace: SampleWorkspaceView,
  getSampleTourProgress: SampleTourProgress,
  getQualificationStatus: QualificationStatusView,
};

export function validateKnownResult(name: string, result: unknown): void {
  const schema = (RESULT_SCHEMAS as Readonly<Record<string, Schema>>)[name];
  schema?.parse(result);
}
