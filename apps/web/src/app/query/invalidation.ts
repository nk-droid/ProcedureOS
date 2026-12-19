import type { QueryClient } from '@tanstack/react-query';
import { ERROR_UI_RULES } from '../bridge/errors.js';
import type { ErrorUiRule, PosError } from '../bridge/errors.js';
import type { CommandName, QueryName } from '../bridge/operations.js';
import { posKeys } from './keys.js';

/**
 * Owner read models the screens will query (design §5.9; italic names are proposals, PA-17-08).
 * Listed so invalidation entries can name them before the owner publishes the query.
 */
export type PlannedQueryName =
  | 'getUiBootstrap'
  | 'getOverviewDashboard'
  | 'listSavedViews'
  | 'listProcedures'
  | 'getProcedure'
  | 'listProcedureVersions'
  | 'listSources'
  | 'listSourceSyncStatus'
  | 'listExecutions'
  | 'getExecutionSummary'
  | 'getQualificationStatus'
  | 'listActiveHolds'
  | 'getContextDossier'
  | 'getDecisionExplanation'
  | 'listEvidenceForRun'
  | 'getTaskView'
  | 'listMyTasks'
  | 'listDeviations'
  | 'getDeviation'
  | 'listEvidence'
  | 'listChangeReviews'
  | 'getChangeReview'
  | 'getIssueProcedureContext'
  | 'getSourceStatusForPage';

export type InvalidatableQuery = QueryName | PlannedQueryName;

/** The planned commands that change what an open screen shows (design §5.9). */
export type PlannedCommandName =
  | 'updateUserPreferences'
  | 'createSavedView'
  | 'updateSavedView'
  | 'archiveSavedView'
  | 'setDefaultSavedView'
  | 'importSource'
  | 'refreshSource'
  | 'startExecution'
  | 'pauseExecution'
  | 'resumeExecution'
  | 'cancelExecution'
  | 'refreshExecutionContext'
  | 'startStep'
  | 'assignStep'
  | 'completeStep'
  | 'submitEvidence'
  | 'decideApproval'
  | 'raiseDeviation'
  | 'classifyDeviation'
  | 'requestWaiver'
  | 'decideWaiver';

/** What the Sources screen shows after a page was checked or imported again. */
const SOURCE_STATE: readonly InvalidatableQuery[] = [
  'listSources',
  'listSourceSyncStatus',
  'getSource',
  'getSourceClauses',
  'diffSourceSnapshots',
];

const RUN_STATE: readonly InvalidatableQuery[] = [
  'getExecutionSummary',
  'listExecutions',
  'getTaskView',
  'listMyTasks',
  'getOverviewDashboard',
];

/** What a human step, its approvals and the run view show after the run moved. */
const HUMAN_WORK_STATE: readonly InvalidatableQuery[] = [
  'getExecution',
  'getExecutionObligations',
  'getTaskDetail',
  'getApprovalHistory',
  'getRequiredEvidence',
  'getExecutionTimeline',
];

/** Who administers the tenant, and the policy version the installation views report. */
const ADMINISTRATION_STATE: readonly InvalidatableQuery[] = [
  'getMyCapabilities',
  'getInstallationDetails',
  'getAdminHealthOverview',
];

const ROLE_MAPPING_STATE: readonly InvalidatableQuery[] = [
  'listRoleMappings',
  'getRoleMapping',
  'previewRoleMapping',
  'getMyCapabilities',
];

/**
 * Command → queries it makes stale (S17-DR-010). Every catalogued command must declare its entry;
 * invalidation is by name prefix, so all params variants refetch.
 */
export const COMMAND_INVALIDATIONS: Readonly<
  Record<CommandName | PlannedCommandName, readonly InvalidatableQuery[]>
> = {
  updateTenantSettings: ['getTenantSettings', 'getUiBootstrap'],
  // The claimant becomes an administrator: navigation and the settings view change with it.
  claimTenantAdministration: ['getTenantSettings', 'getUiBootstrap', ...ADMINISTRATION_STATE],
  // Holders and counts change; so may the caller's own capabilities.
  assignRole: ['listRoles', 'listRoleAssignments', ...ADMINISTRATION_STATE],
  revokeRoleAssignment: ['listRoles', 'listRoleAssignments', ...ADMINISTRATION_STATE],
  // A mapping's details, member counts and resolution change; so may who can act on the items
  // bound to it, the caller included.
  createRoleMapping: ['listRoleMappings'],
  updateRoleMapping: ROLE_MAPPING_STATE,
  archiveRoleMapping: ROLE_MAPPING_STATE,
  addRoleMappingMember: ROLE_MAPPING_STATE,
  removeRoleMappingMember: ROLE_MAPPING_STATE,
  // The item's status and the open and replaying counts change, in the overview too.
  replayDeadLetterItem: ['listDeadLetterItems', 'getBackgroundJobHealth', 'getAdminHealthOverview'],
  discardDeadLetterItem: [
    'listDeadLetterItems',
    'getBackgroundJobHealth',
    'getAdminHealthOverview',
  ],
  updateUserPreferences: ['getUiBootstrap'],
  // Every register's attestation changes; open runs re-resolve on their own next checkpoint.
  recordIssueSecurityAttestation: ['listIssueSecurityAttestations'],
  createSavedView: ['listSavedViews'],
  updateSavedView: ['listSavedViews'],
  archiveSavedView: ['listSavedViews'],
  setDefaultSavedView: ['listSavedViews', 'getUiBootstrap'],
  createProcedure: ['listProcedures', 'getOverviewDashboard'],
  createProcedureDraft: ['listProcedureVersions', 'listProcedureDrafts'],
  saveProcedureDraft: ['getProcedureDraft', 'listProcedureDrafts'],
  importSource: SOURCE_STATE,
  refreshSource: [...SOURCE_STATE, 'getSourceStatusForPage'],
  validateProcedure: ['getCompilationResult', 'listProcedureVersions'],
  // Submitting locks the draft; a review that asks for changes opens it again.
  submitProcedureForReview: [
    'listProcedureVersions',
    'getProcedure',
    'getProcedureDraft',
    'listProcedureDrafts',
  ],
  recordProcedureReview: ['listProcedureVersions', 'getProcedureDraft', 'listProcedureDrafts'],
  publishProcedureVersion: [
    'listProcedureVersions',
    'getProcedureVersionDiff',
    'getProcedure',
    'listProcedures',
  ],
  startExecution: [...RUN_STATE, 'getIssueProcedureContext', 'getIssueLinks'],
  linkExecutionToIssue: ['getIssueLinks', 'getIssueProcedureContext'],
  pauseExecution: RUN_STATE,
  resumeExecution: RUN_STATE,
  cancelExecution: [...RUN_STATE, 'getIssueProcedureContext'],
  refreshExecutionContext: [
    'getExecutionSummary',
    'getContextDossier',
    'getDecisionExplanation',
    'getTaskView',
  ],
  startStep: ['getExecutionSummary', 'getTaskView', 'listMyTasks'],
  assignStep: ['getExecutionSummary', 'getTaskView', 'listMyTasks'],
  completeStep: [...RUN_STATE, ...HUMAN_WORK_STATE, 'listEvidenceForRun'],
  submitEvidence: [
    'getTaskView',
    'listEvidenceForRun',
    'listEvidence',
    'getRequiredEvidence',
    'getExecution',
    'getExecutionObligations',
  ],
  recordEvidenceAssessment: [
    'getRequiredEvidence',
    'getExecution',
    'getExecutionObligations',
    'getExecutionTimeline',
  ],
  decideApproval: [...RUN_STATE, ...HUMAN_WORK_STATE, 'getQualificationStatus'],
  recordQualificationDecision: [
    ...RUN_STATE,
    ...HUMAN_WORK_STATE,
    'getQualificationStatus',
    'getRejectedAttempts',
  ],
  raiseDeviation: ['listDeviations', 'getExecutionSummary', 'getOverviewDashboard'],
  classifyDeviation: ['getDeviation', 'listDeviations'],
  requestWaiver: ['getDeviation', 'listDeviations', 'getExecutionSummary'],
  // The sample commands change what a whole workspace shows; the data layer also resets the cache.
  startProcedureDrafting: ['listDraftingRuns', 'getSampleTourProgress'],
  loadSampleWorkspace: ['getSampleWorkspace', 'getSampleTourProgress'],
  resetSampleWorkspace: ['getSampleWorkspace', 'getSampleTourProgress'],
  publishSampleSopRevision: [...SOURCE_STATE, 'getSampleWorkspace', 'getSampleTourProgress'],
  decideWaiver: ['getDeviation', 'listDeviations', 'getExecutionSummary', 'getTaskView'],
};

export function invalidatedQueries(
  command: CommandName | PlannedCommandName,
): readonly InvalidatableQuery[] {
  return COMMAND_INVALIDATIONS[command];
}

/** Marks the command's declared queries stale; mounted ones refetch now, the rest on next use. */
export async function invalidateAfterCommand(
  queryClient: QueryClient,
  command: CommandName | PlannedCommandName,
): Promise<void> {
  await Promise.all(
    invalidatedQueries(command).map((name) =>
      queryClient.invalidateQueries({ queryKey: posKeys.all(name) }),
    ),
  );
}

/**
 * S17-DR-020: after `FORBIDDEN`, `SOD_VIOLATION` or `DELEGATION_INVALID` the capability snapshot
 * may be out of date, so it is refetched; the UI never decides authorization itself.
 */
export async function refreshCapabilitiesAfter(
  queryClient: QueryClient,
  error: PosError,
): Promise<boolean> {
  const rule: ErrorUiRule = ERROR_UI_RULES[error.code];
  if (rule.refetchCapabilities !== true) return false;
  await queryClient.invalidateQueries({ queryKey: posKeys.all('getMyCapabilities') });
  return true;
}
