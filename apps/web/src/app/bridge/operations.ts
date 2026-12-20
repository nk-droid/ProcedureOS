import type {
  AddRoleMappingMemberPayload,
  CompilationResultView,
  CreateProcedureDraftPayload,
  CreateProcedureDraftResult,
  CreateProcedurePayload,
  CreateProcedureResult,
  ExecutionSummary,
  ExecutionView,
  GetCompilationResultParams,
  GetExecutionObligationsParams,
  GetExecutionObligationsResult,
  GetExecutionParams,
  GetExecutionTimelineParams,
  GetExecutionTimelineResult,
  GetIssueLinksParams,
  GetIssueLinksResult,
  GetProcedureParams,
  GetRejectedAttemptsResult as GetRejectedAttemptsResultSchema,
  GetRequiredEvidenceParams,
  EvidenceVersionView,
  GetEvidenceParams,
  ListEvidenceParams,
  GetEvidenceResult,
  GetRequiredEvidenceResult,
  DiffSourceSnapshotsParams,
  DiffSourceSnapshotsResult,
  GetSourceClausesParams,
  GetSourceParams,
  GetSourceResult,
  GetSourceSnapshotParams,
  GetSourceSnapshotResult,
  StartStepPayload,
  StartStepResult,
  CompleteStepPayload,
  CompleteStepResult,
  EvidenceSubmissionResult,
  RecordEvidenceAssessmentPayload,
  RecordEvidenceAssessmentResult,
  RecordQualificationDecisionPayload,
  RecordQualificationDecisionResult,
  SubmitEvidencePayload,
  ImportSourceInput,
  ImportSourceResult,
  RefreshSourceInput,
  RefreshSourceResult,
  LinkExecutionToIssuePayload,
  LinkExecutionToIssueResult,
  ListExecutionsParams,
  ListProceduresParams,
  ListSourcesParams,
  PermissionFilteredExplanation,
  ProcedureView,
  PublishProcedureVersionPayload,
  PublishProcedureVersionResult,
  RecordProcedureReviewPayload,
  RecordProcedureReviewResult,
  SourceClauseItem,
  SourceSummary,
  StartExecutionPayload,
  StartExecutionResult,
  GetProcedureDraftParams,
  ListProcedureDraftsParams,
  ListProcedureDraftsResult,
  ProcedureDraftView,
  SaveProcedureDraftPayload,
  SaveProcedureDraftResult,
  SubmitProcedureForReviewPayload,
  SubmitProcedureForReviewResult,
  ValidateProcedurePayload,
  ValidateProcedureResult,
  AddRoleMappingMemberResult,
  AdminHealthOverview,
  ArchiveRoleMappingPayload,
  AssignRolePayload,
  AssignRoleResult,
  BackgroundJobHealth,
  ClaimTenantAdministrationResult,
  CreateRoleMappingPayload,
  DeadLetterItemChange,
  DeadLetterItemView,
  DiscardDeadLetterItemPayload,
  GetBackgroundJobHealthParams,
  GetMyCapabilitiesParams,
  GetMyCapabilitiesResult,
  DraftingRunSummary,
  DraftingRunView,
  GetDraftingRunParams,
  ListDraftingRunsParams,
  StartProcedureDraftingPayload,
  StartProcedureDraftingResult,
  GetRoleMappingParams,
  PublishSampleSopRevisionResult,
  SampleTourProgress,
  SampleWorkspaceLoadResult,
  SampleWorkspaceView,
  GetRoleMappingResult,
  InstallationDetails,
  IssueSecurityAttestations,
  ListDeadLetterItemsParams,
  ListRoleAssignmentsParams,
  ListRoleMappingsParams,
  ListRolesParams,
  Page,
  PreviewRoleMappingParams,
  PreviewRoleMappingResult,
  RemoveRoleMappingMemberPayload,
  RemoveRoleMappingMemberResult,
  ReplayDeadLetterItemPayload,
  RevokeRoleAssignmentPayload,
  RevokeRoleAssignmentResult,
  RoleAssignmentView,
  RoleMappingChangeResult,
  RoleMappingView,
  RoleView,
  SearchPrincipalsParams,
  SearchPrincipalsResult,
  SystemStatus,
  TenantSettingsView,
  UpdateRoleMappingPayload,
  UpdateTenantSettingsPayload,
  UpdateTenantSettingsResult,
} from '@procedureos/contracts';
import type {
  DecideApprovalPayload,
  DecideApprovalResult,
  GetApprovalHistoryParams,
  GetApprovalHistoryResult,
} from '@procedureos/contracts/work';
import type {
  GetDecisionExplanationParams,
  GetProcedureVersionDiffParams,
  GetTaskDetailParams,
  TaskDetailView,
  ListProcedureVersionsParams,
  ListProcedureVersionsResult,
  ProcedureVersionDiffView,
  GetQualificationStatusParams,
  QualificationStatusView,
} from './proposedQueries.js';

/**
 * Typed operations the UI calls, keyed by query/command name. Types come from the owners'
 * contracts; add an entry when an owner publishes a query or command the UI uses.
 */
type GetRejectedAttemptsResult = ReturnType<typeof GetRejectedAttemptsResultSchema.parse>;

export type QueryCatalog = {
  getSystemStatus: { params: Record<string, never>; result: SystemStatus };
  getMyCapabilities: { params: GetMyCapabilitiesParams; result: GetMyCapabilitiesResult };
  previewRoleMapping: { params: PreviewRoleMappingParams; result: PreviewRoleMappingResult };
  getTenantSettings: { params: Record<string, never>; result: TenantSettingsView };
  listRoles: { params: ListRolesParams; result: Page<RoleView> };
  listRoleAssignments: { params: ListRoleAssignmentsParams; result: Page<RoleAssignmentView> };
  searchPrincipals: { params: SearchPrincipalsParams; result: SearchPrincipalsResult };
  listRoleMappings: { params: ListRoleMappingsParams; result: Page<RoleMappingView> };
  getRoleMapping: { params: GetRoleMappingParams; result: GetRoleMappingResult };
  getBackgroundJobHealth: { params: GetBackgroundJobHealthParams; result: BackgroundJobHealth };
  listDeadLetterItems: { params: ListDeadLetterItemsParams; result: Page<DeadLetterItemView> };
  getInstallationDetails: { params: Record<string, never>; result: InstallationDetails };
  listIssueSecurityAttestations: {
    params: Record<string, never>;
    result: IssueSecurityAttestations;
  };
  getAdminHealthOverview: { params: Record<string, never>; result: AdminHealthOverview };
  // S04 sources (`procedure.read`).
  listSources: { params: ListSourcesParams; result: Page<SourceSummary> };
  getSource: { params: GetSourceParams; result: GetSourceResult };
  getSourceSnapshot: { params: GetSourceSnapshotParams; result: GetSourceSnapshotResult };
  getSourceClauses: { params: GetSourceClausesParams; result: Page<SourceClauseItem> };
  diffSourceSnapshots: { params: DiffSourceSnapshotsParams; result: DiffSourceSnapshotsResult };
  // S09 catalog and S06 compilation.
  listProcedures: { params: ListProceduresParams; result: Page<ProcedureView> };
  getProcedure: { params: GetProcedureParams; result: ProcedureView };
  getCompilationResult: { params: GetCompilationResultParams; result: CompilationResultView };
  // S10 runtime, S12 evidence and audit.
  listExecutions: { params: ListExecutionsParams; result: Page<ExecutionSummary> };
  getExecution: { params: GetExecutionParams; result: ExecutionView };
  getExecutionObligations: {
    params: GetExecutionObligationsParams;
    result: GetExecutionObligationsResult;
  };
  getRequiredEvidence: { params: GetRequiredEvidenceParams; result: GetRequiredEvidenceResult };
  getEvidence: { params: GetEvidenceParams; result: GetEvidenceResult };
  listEvidence: { params: ListEvidenceParams; result: Page<EvidenceVersionView> };
  getExecutionTimeline: { params: GetExecutionTimelineParams; result: GetExecutionTimelineResult };
  getRejectedAttempts: { params: GetExecutionParams; result: GetRejectedAttemptsResult };
  // S15 execution to Jira issue links (`execution.read`, per viewer).
  getIssueLinks: { params: GetIssueLinksParams; result: GetIssueLinksResult };
  // S09 versions and S05 explanation (types re-exported through proposedQueries.ts).
  listProcedureVersions: {
    params: ListProcedureVersionsParams;
    result: ListProcedureVersionsResult;
  };
  // The draft editor: a draft with its text, and the drafts of a procedure still open.
  getProcedureDraft: { params: GetProcedureDraftParams; result: ProcedureDraftView };
  listProcedureDrafts: { params: ListProcedureDraftsParams; result: ListProcedureDraftsResult };
  getProcedureVersionDiff: {
    params: GetProcedureVersionDiffParams;
    result: ProcedureVersionDiffView;
  };
  getDecisionExplanation: {
    params: GetDecisionExplanationParams;
    result: PermissionFilteredExplanation;
  };
  // S11 human work (contracts under `@procedureos/contracts/work`).
  getTaskDetail: { params: GetTaskDetailParams; result: TaskDetailView };
  getApprovalHistory: { params: GetApprovalHistoryParams; result: GetApprovalHistoryResult };
  // Sample workspace (judge path A1 to A3): any signed-in user.
  getSampleWorkspace: { params: Record<string, never>; result: SampleWorkspaceView };
  getSampleTourProgress: { params: Record<string, never>; result: SampleTourProgress };
  // AI drafter (judge path B): runs execute in the worker, so screens poll `getDraftingRun`.
  getDraftingRun: { params: GetDraftingRunParams; result: DraftingRunView };
  listDraftingRuns: { params: ListDraftingRunsParams; result: Page<DraftingRunSummary> };
  // S13 qualification read (`qualification.read`): the current record of a run, after a reload.
  getQualificationStatus: { params: GetQualificationStatusParams; result: QualificationStatusView };
};
export type QueryName = keyof QueryCatalog;
export type QueryParams<Q extends QueryName> = QueryCatalog[Q]['params'];
export type QueryResult<Q extends QueryName> = QueryCatalog[Q]['result'];

export type CommandCatalog = {
  updateTenantSettings: {
    payload: UpdateTenantSettingsPayload;
    result: UpdateTenantSettingsResult;
  };
  claimTenantAdministration: {
    payload: Record<string, never>;
    result: ClaimTenantAdministrationResult;
  };
  recordIssueSecurityAttestation: {
    payload: Record<string, never>;
    result: IssueSecurityAttestations;
  };
  assignRole: { payload: AssignRolePayload; result: AssignRoleResult };
  revokeRoleAssignment: {
    payload: RevokeRoleAssignmentPayload;
    result: RevokeRoleAssignmentResult;
  };
  createRoleMapping: { payload: CreateRoleMappingPayload; result: RoleMappingChangeResult };
  updateRoleMapping: { payload: UpdateRoleMappingPayload; result: RoleMappingChangeResult };
  archiveRoleMapping: { payload: ArchiveRoleMappingPayload; result: RoleMappingChangeResult };
  addRoleMappingMember: {
    payload: AddRoleMappingMemberPayload;
    result: AddRoleMappingMemberResult;
  };
  removeRoleMappingMember: {
    payload: RemoveRoleMappingMemberPayload;
    result: RemoveRoleMappingMemberResult;
  };
  replayDeadLetterItem: { payload: ReplayDeadLetterItemPayload; result: DeadLetterItemChange };
  discardDeadLetterItem: { payload: DiscardDeadLetterItemPayload; result: DeadLetterItemChange };
  importSource: { payload: ImportSourceInput; result: ImportSourceResult };
  refreshSource: { payload: RefreshSourceInput; result: RefreshSourceResult };
  createProcedure: { payload: CreateProcedurePayload; result: CreateProcedureResult };
  createProcedureDraft: {
    payload: CreateProcedureDraftPayload;
    result: CreateProcedureDraftResult;
  };
  saveProcedureDraft: { payload: SaveProcedureDraftPayload; result: SaveProcedureDraftResult };
  validateProcedure: { payload: ValidateProcedurePayload; result: ValidateProcedureResult };
  submitProcedureForReview: {
    payload: SubmitProcedureForReviewPayload;
    result: SubmitProcedureForReviewResult;
  };
  recordProcedureReview: {
    payload: RecordProcedureReviewPayload;
    result: RecordProcedureReviewResult;
  };
  publishProcedureVersion: {
    payload: PublishProcedureVersionPayload;
    result: PublishProcedureVersionResult;
  };
  startExecution: { payload: StartExecutionPayload; result: StartExecutionResult };
  startStep: { payload: StartStepPayload; result: StartStepResult };
  completeStep: { payload: CompleteStepPayload; result: CompleteStepResult };
  submitEvidence: { payload: SubmitEvidencePayload; result: EvidenceSubmissionResult };
  recordEvidenceAssessment: {
    payload: RecordEvidenceAssessmentPayload;
    result: RecordEvidenceAssessmentResult;
  };
  decideApproval: { payload: DecideApprovalPayload; result: DecideApprovalResult };
  recordQualificationDecision: {
    payload: RecordQualificationDecisionPayload;
    result: RecordQualificationDecisionResult;
  };
  linkExecutionToIssue: {
    payload: LinkExecutionToIssuePayload;
    result: LinkExecutionToIssueResult;
  };
  startProcedureDrafting: {
    payload: StartProcedureDraftingPayload;
    result: StartProcedureDraftingResult;
  };
  loadSampleWorkspace: { payload: Record<string, never>; result: SampleWorkspaceLoadResult };
  resetSampleWorkspace: { payload: Record<string, never>; result: SampleWorkspaceLoadResult };
  publishSampleSopRevision: {
    payload: Record<string, never>;
    result: PublishSampleSopRevisionResult;
  };
};
export type CommandName = keyof CommandCatalog;
export type CommandPayload<C extends CommandName> = CommandCatalog[C]['payload'];
export type CommandResult<C extends CommandName> = CommandCatalog[C]['result'];
